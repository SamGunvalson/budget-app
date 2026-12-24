-- Email ingest checks: role privileges, opt-in, RLS, import, dedupe, retry,
-- category choice, the review guard, and closed accounts.
-- Run with psql -X -v ON_ERROR_STOP=1 as the owner of an initialized local DB.
-- Fixtures and mutations are rolled back; never run against a live database.
BEGIN;
-- Asserts that a statement fails with the given SQLSTATE.
CREATE FUNCTION pg_temp.fails(q text, want text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE q; EXCEPTION WHEN OTHERS THEN
    ASSERT SQLSTATE = want, format('%s: got %s %s', q, SQLSTATE, SQLERRM); RETURN; END;
  RAISE EXCEPTION 'expected % from: %', want, q USING ERRCODE='P0004';
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.fails(text,text) TO PUBLIC;
-- Results of calls made as email_ingest, which cannot read the tables itself.
CREATE TEMP TABLE r(k text, v jsonb);
GRANT ALL ON r TO PUBLIC;
INSERT INTO auth.users(id,email,encrypted_password) VALUES
 ('10000000-0000-0000-0000-000000000001','ia@example.invalid','x'),
 ('10000000-0000-0000-0000-000000000002','ib@example.invalid','x');
INSERT INTO accounts(id,user_id,name,type) SELECT id,id,'card','credit_card' FROM auth.users WHERE email LIKE 'i_@example.invalid';
INSERT INTO categories(id,user_id,name,type) VALUES
 ('30000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Dining','wants'),
 ('30000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','Groceries','needs'),
 ('30000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000001','Uncategorized','income'),
 ('30000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000002','Theirs','needs');

-- privileges
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['transactions','accounts','categories','email_ingest_settings','alert_card_mappings','email_ingest_log'] LOOP
  ASSERT NOT has_table_privilege('email_ingest','public.'||t,'SELECT,INSERT,UPDATE,DELETE'), t; 
 END LOOP;
 ASSERT NOT has_table_privilege('authenticated','email_ingest_log','INSERT,UPDATE');
 ASSERT NOT has_table_privilege('anon','email_ingest_log','SELECT');
 ASSERT NOT has_schema_privilege('authenticated','ingest','USAGE');
 ASSERT NOT has_function_privilege('email_ingest','ingest.import_alert(uuid,text,text,text,bigint,date,text,text[])','EXECUTE');
 ASSERT NOT has_function_privilege('email_ingest','ingest.fallback_category(uuid)','EXECUTE');
 ASSERT NOT has_function_privilege('anon','retry_email_alerts()','EXECUTE');
 ASSERT (SELECT bool_and(relrowsecurity) FROM pg_class WHERE relname IN ('email_ingest_settings','alert_card_mappings','email_ingest_log'));
END $$;

-- opt-in required
SET LOCAL ROLE email_ingest;
SELECT pg_temp.fails($q$SELECT ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','m0','wellsfargo','1234',100,current_date,'X')$q$,'42501');
DO $$ BEGIN ASSERT ingest.user_status('10000000-0000-0000-0000-000000000001')='not_set_up'; END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000001","role":"authenticated"}',true) \g /dev/null

-- settings RLS and default off
INSERT INTO email_ingest_settings(user_id) VALUES('10000000-0000-0000-0000-000000000001');
DO $$ BEGIN ASSERT NOT (SELECT enabled FROM email_ingest_settings); END $$;
SELECT pg_temp.fails($q$UPDATE email_ingest_settings SET fallback_category_id='30000000-0000-0000-0000-000000000004'$q$,'42501');
SELECT pg_temp.fails($q$INSERT INTO email_ingest_settings(user_id) VALUES('10000000-0000-0000-0000-000000000002')$q$,'42501');
SELECT pg_temp.fails($q$INSERT INTO alert_card_mappings(user_id,issuer,card_last4,account_id) VALUES('10000000-0000-0000-0000-000000000001','wellsfargo','9999','10000000-0000-0000-0000-000000000002')$q$,'42501');
SELECT pg_temp.fails($q$INSERT INTO email_ingest_log(user_id,message_id,status) VALUES('10000000-0000-0000-0000-000000000001','z','failed')$q$,'42501');
UPDATE email_ingest_settings SET enabled=true;
RESET ROLE;

-- unmapped card, then retry keeps hints
SET LOCAL ROLE email_ingest;
INSERT INTO r SELECT 'm1',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','m1','wellsfargo','1234',1250,current_date,'CAFE 123',ARRAY['Nope','dining']);
SELECT pg_temp.fails($q$SELECT ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','m9','wellsfargo','1234',0,current_date,'X')$q$,'22023');
SELECT pg_temp.fails($q$SELECT ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','m9','wellsfargo','1234',5,current_date+30,'X')$q$,'22023');
SELECT ingest.record_email_event('10000000-0000-0000-0000-000000000001','m5','failed','parse') \g /dev/null
RESET ROLE;
SET LOCAL ROLE authenticated;
INSERT INTO alert_card_mappings(user_id,issuer,card_last4,account_id) VALUES('10000000-0000-0000-0000-000000000001','wellsfargo','1234','10000000-0000-0000-0000-000000000001');
DO $$ BEGIN
 ASSERT (SELECT v->>'status' FROM r WHERE k='m1')='unmapped_card';
 ASSERT retry_email_alerts()=1; ASSERT retry_email_alerts()=0;
 ASSERT (SELECT needs_review AND amount=1250 AND NOT is_income AND category_id='30000000-0000-0000-0000-000000000001' FROM transactions WHERE source_ref='email:m1');
END $$;
RESET ROLE;

-- dedupe, failed-then-success, fallback naming
SET LOCAL ROLE email_ingest;
INSERT INTO r SELECT 'dup',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','m1','wellsfargo','1234',1250,current_date,'CAFE 123');
INSERT INTO r SELECT 'm5',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','m5','wellsfargo','1234',300,current_date,'Mystery');
RESET ROLE;
DO $$ BEGIN
 ASSERT (SELECT (v->>'duplicate')::bool AND v->>'transaction_id' IS NOT NULL FROM r WHERE k='dup');
 ASSERT (SELECT v->>'status' FROM r WHERE k='m5')='imported';
 ASSERT (SELECT c.name='Uncategorized purchases' AND c.type='wants' FROM transactions t JOIN categories c ON c.id=t.category_id WHERE source_ref='email:m5');
 ASSERT (SELECT count(*)=1 FROM transactions WHERE source_ref='email:m1');
END $$;

-- review guard
SET LOCAL ROLE authenticated;
UPDATE transactions SET category_id='30000000-0000-0000-0000-000000000002', source_ref='email:zz' WHERE source_ref='email:m1';
DO $$ BEGIN ASSERT (SELECT NOT needs_review FROM transactions WHERE source_ref='email:m1'); END $$;
UPDATE transactions SET needs_review=true WHERE source_ref='email:m1';
DO $$ BEGIN
 ASSERT (SELECT NOT needs_review FROM transactions WHERE source_ref='email:m1');
 ASSERT (SELECT needs_review FROM transactions WHERE source_ref='email:m5');
END $$;
SELECT soft_delete_transaction(id) FROM transactions WHERE source_ref='email:m5' \g /dev/null
DELETE FROM email_ingest_log WHERE message_id='m5';
RESET ROLE;

-- merchant history beats hint; projections ignored; deleted stays deleted
INSERT INTO transactions(user_id,account_id,category_id,amount,description,payee,transaction_date,is_income,status)
VALUES('10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',1,'CAFE','CAFE',current_date+5,false,'projected');
SET LOCAL ROLE email_ingest;
INSERT INTO r SELECT 'm6',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','m6','wellsfargo','1234',700,current_date,'Cafe #77',ARRAY['Dining']);
INSERT INTO r SELECT 'm5b',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','m5','wellsfargo','1234',300,current_date,'Mystery');
RESET ROLE;
DO $$ BEGIN
 ASSERT (SELECT category_id='30000000-0000-0000-0000-000000000002' FROM transactions WHERE source_ref='email:m6');
 ASSERT (SELECT v->>'status' FROM r WHERE k='m5b')='skipped';
END $$;

-- an alert for a recurring charge links to the generated row instead of adding one
INSERT INTO recurring_templates(id,user_id,account_id,category_id,description,amount,frequency,start_date,is_split)
SELECT ('40000000-0000-0000-0000-00000000000'||n)::uuid,'10000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','Sub '||n,100,'monthly',current_date, n=2
FROM generate_series(1,4) n;
-- 1: plain; 2: split; 3 and 4: same amount, so ambiguous.
INSERT INTO transactions(user_id,account_id,category_id,amount,description,transaction_date,status,recurring_template_id,recurring_occurrence_date)
SELECT '10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',
  a,'Sub '||n,current_date+2,'pending',('40000000-0000-0000-0000-00000000000'||n)::uuid,current_date+2
FROM (VALUES (1,1111),(2,2222),(3,3333),(4,3333)) v(n,a);
SET LOCAL ROLE email_ingest;
INSERT INTO r SELECT 'r1',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','r1','wellsfargo','1234',1111,current_date,'SUB');
INSERT INTO r SELECT 'r2',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','r2','wellsfargo','1234',2222,current_date,'SUB');
INSERT INTO r SELECT 'r3',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','r3','wellsfargo','1234',3333,current_date,'SUB');
INSERT INTO r SELECT 'r1again',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','r1b','wellsfargo','1234',1111,current_date,'SUB');
RESET ROLE;
DO $$ BEGIN
 ASSERT (SELECT status='posted' AND transaction_date=current_date AND recurring_occurrence_date=current_date+2 AND NOT needs_review
   FROM transactions WHERE amount=1111 AND recurring_template_id IS NOT NULL);
 ASSERT (SELECT status='pending' AND transaction_date=current_date FROM transactions WHERE amount=2222);
 ASSERT (SELECT count(*)=1 FROM transactions WHERE amount=2222);
 ASSERT (SELECT bool_and(status='pending') AND count(*)=2 FROM transactions WHERE amount=3333 AND source_ref IS NULL);
 ASSERT (SELECT count(*)=1 FROM transactions WHERE source_ref='email:r3');
 -- The row already claimed by r1 cannot absorb a second charge.
 ASSERT (SELECT count(*)=1 FROM transactions WHERE source_ref='email:r1b');
 ASSERT (SELECT v->>'transaction_id' FROM r WHERE k='r1')=(SELECT id::text FROM transactions WHERE amount=1111 AND recurring_template_id IS NOT NULL);
END $$;

-- closed account and cross-user isolation
UPDATE accounts SET closed_at=current_date WHERE id='10000000-0000-0000-0000-000000000001';
SET LOCAL ROLE email_ingest;
INSERT INTO r SELECT 'm7',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','m7','wellsfargo','1234',700,current_date,'Z');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}',true) \g /dev/null
DO $$ BEGIN
 ASSERT (SELECT v->>'status' FROM r WHERE k='m7')='account_unavailable';
 ASSERT (SELECT count(*) FROM email_ingest_log)+(SELECT count(*) FROM alert_card_mappings)+(SELECT count(*) FROM email_ingest_settings)=0;
 ASSERT retry_email_alerts()=0;
END $$;
RESET ROLE;
ROLLBACK;
