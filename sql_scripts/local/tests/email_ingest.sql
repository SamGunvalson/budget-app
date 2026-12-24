-- Email ingest checks: role privileges, opt-in, RLS, import, dedupe, retry, bills,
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
 FOREACH t IN ARRAY ARRAY['transactions','accounts','categories','email_ingest_settings','alert_card_mappings','bill_template_mappings','email_ingest_log'] LOOP
  ASSERT NOT has_table_privilege('email_ingest','public.'||t,'SELECT,INSERT,UPDATE,DELETE'), t; 
 END LOOP;
 ASSERT NOT has_table_privilege('authenticated','email_ingest_log','INSERT,UPDATE');
 ASSERT NOT has_table_privilege('anon','email_ingest_log','SELECT');
 ASSERT NOT has_schema_privilege('authenticated','ingest','USAGE');
 ASSERT NOT has_function_privilege('email_ingest','ingest.import_alert(uuid,text,text,text,bigint,date,text,text[])','EXECUTE');
 ASSERT NOT has_function_privilege('email_ingest','ingest.fallback_category(uuid)','EXECUTE');
 ASSERT NOT has_function_privilege('anon','retry_email_alerts()','EXECUTE');
 ASSERT (SELECT bool_and(relrowsecurity) FROM pg_class WHERE relname IN ('email_ingest_settings','alert_card_mappings','bill_template_mappings','email_ingest_log'));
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

-- equal charges a day apart are told apart by the merchant name
INSERT INTO recurring_templates(id,user_id,account_id,category_id,description,payee,amount,frequency,start_date)
SELECT ('40000000-0000-0000-0000-00000000000'||n)::uuid,'10000000-0000-0000-0000-000000000001',
  '10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',d,p,4444,'monthly',current_date
FROM (VALUES (5,'Claude','Anthropic'),(6,'ChatGPT','OpenAI')) v(n,d,p);
INSERT INTO transactions(user_id,account_id,category_id,amount,description,payee,transaction_date,status,recurring_template_id,recurring_occurrence_date)
SELECT user_id,account_id,category_id,amount,description,payee,current_date+(description='Claude')::int,'pending',id,current_date+(description='Claude')::int
FROM recurring_templates WHERE amount=4444;
SET LOCAL ROLE email_ingest;
-- Neither is named, or both are: still ambiguous.
INSERT INTO r SELECT 't0',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','t0','wellsfargo','1234',4444,current_date,'Claudette Cafe');
INSERT INTO r SELECT 't1',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','t1','wellsfargo','1234',4444,current_date,'Claude ChatGPT');
INSERT INTO r SELECT 't2',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','t2','wellsfargo','1234',4444,current_date,'Openai *chatgpt Subscr');
INSERT INTO r SELECT 't3',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','t3','wellsfargo','1234',4444,current_date,'Anthropic* Claude Sub');
RESET ROLE;
DO $$ BEGIN
 ASSERT (SELECT count(*)=2 FROM transactions WHERE source_ref IN ('email:t0','email:t1'));
 ASSERT NOT EXISTS (SELECT 1 FROM transactions WHERE source_ref IN ('email:t2','email:t3'));
 ASSERT (SELECT v->>'transaction_id' FROM r WHERE k='t2')=(SELECT id::text FROM transactions WHERE amount=4444 AND description='ChatGPT');
 ASSERT (SELECT v->>'transaction_id' FROM r WHERE k='t3')=(SELECT id::text FROM transactions WHERE amount=4444 AND description='Claude');
 ASSERT (SELECT bool_and(status='posted') FROM transactions WHERE recurring_template_id IN ('40000000-0000-0000-0000-000000000005','40000000-0000-0000-0000-000000000006'));
END $$;

-- bills: unmapped, link, nearest occurrence, credit, posted, reapply, card payment
INSERT INTO recurring_templates(id,user_id,account_id,category_id,description,amount,frequency,start_date)
SELECT ('50000000-0000-0000-0000-00000000000'||n)::uuid, u, u, c,'Util '||n,5000,'monthly',current_date
FROM (VALUES (1,'10000000-0000-0000-0000-000000000001'::uuid,'30000000-0000-0000-0000-000000000002'::uuid),
             (2,'10000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000004')) v(n,u,c);
INSERT INTO transactions(id,user_id,account_id,category_id,amount,description,transaction_date,status,recurring_template_id,recurring_occurrence_date)
SELECT ('60000000-0000-0000-0000-00000000000'||n)::uuid,'10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000002',
  5000,'Util',current_date+d,s,'50000000-0000-0000-0000-000000000001',current_date+d
FROM (VALUES (1,5,'pending'),(2,35,'projected'),(3,65,'projected')) v(n,d,s);
SET LOCAL ROLE email_ingest;
SELECT pg_temp.fails($q$SELECT ingest.ingest_bill('10000000-0000-0000-0000-000000000001','b0','xcelenergy','9022',-5,current_date,'Xcel')$q$,'22023');
SELECT pg_temp.fails($q$SELECT ingest.ingest_bill('10000000-0000-0000-0000-000000000002','b0','xcelenergy','9022',5,current_date,'Xcel')$q$,'42501');
INSERT INTO r SELECT 'b1',ingest.ingest_bill('10000000-0000-0000-0000-000000000001','b1','xcelenergy','9022',8219,current_date+9,'Xcel');
INSERT INTO r SELECT 'bold',ingest.ingest_bill('10000000-0000-0000-0000-000000000001','bold','xcelenergy','9022',1,current_date-1,'Xcel');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.fails($q$INSERT INTO bill_template_mappings(user_id,issuer,account_last4,biller,recurring_template_id) VALUES('10000000-0000-0000-0000-000000000001','xcelenergy','9022','Xcel','50000000-0000-0000-0000-000000000002')$q$,'42501');
INSERT INTO bill_template_mappings(user_id,issuer,account_last4,biller,recurring_template_id) VALUES('10000000-0000-0000-0000-000000000001','xcelenergy','9022','Xcel','50000000-0000-0000-0000-000000000001');
DO $$ BEGIN
 ASSERT (SELECT v->>'status' FROM r WHERE k='b1')='unmapped_bill';
 ASSERT (SELECT v->>'status' FROM r WHERE k='bold')='skipped';
 ASSERT retry_email_alerts()=1; ASSERT retry_email_alerts()=0;
 ASSERT (SELECT amount=8219 AND transaction_date=current_date+9 AND recurring_occurrence_date=current_date+5 AND status='pending' AND NOT needs_review
   FROM transactions WHERE id='60000000-0000-0000-0000-000000000001');
 ASSERT (SELECT bool_and(amount=5000) AND count(*)=2 FROM transactions WHERE recurring_template_id='50000000-0000-0000-0000-000000000001' AND id<>'60000000-0000-0000-0000-000000000001');
END $$;
-- a template edit clears the row; the regenerated one gets the bill back
SELECT soft_delete_recurring_projections(ARRAY['50000000-0000-0000-0000-000000000001']::uuid[],ARRAY['60000000-0000-0000-0000-000000000001']::uuid[],current_date) \g /dev/null
INSERT INTO transactions(id,user_id,account_id,category_id,amount,description,transaction_date,status,recurring_template_id,recurring_occurrence_date)
VALUES('60000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000002',5000,'Util',current_date+5,'pending','50000000-0000-0000-0000-000000000001',current_date+5);
DO $$ BEGIN
 ASSERT retry_email_alerts()=1;
 ASSERT (SELECT amount=8219 FROM transactions WHERE id='60000000-0000-0000-0000-000000000004');
END $$;
RESET ROLE;
SET LOCAL ROLE email_ingest;
-- credit removes that month only, and a later bill for it does not touch another month
INSERT INTO r SELECT 'b2',ingest.ingest_bill('10000000-0000-0000-0000-000000000001','b2','xcelenergy','9022',0,current_date+35,'Xcel');
INSERT INTO r SELECT 'b3',ingest.ingest_bill('10000000-0000-0000-0000-000000000001','b3','xcelenergy','9022',700,current_date+35,'Xcel');
INSERT INTO r SELECT 'b4',ingest.ingest_bill('10000000-0000-0000-0000-000000000001','b4','xcelenergy','9022',700,current_date+100,'Xcel');
-- the card charge paying the bill links to the bill's row
INSERT INTO r SELECT 'b5',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','b5','wellsfargo','1234',8219,current_date+7,'XCEL');
INSERT INTO r SELECT 'b6',ingest.ingest_bill('10000000-0000-0000-0000-000000000001','b6','xcelenergy','9022',900,current_date+9,'Xcel');
RESET ROLE;
DO $$ BEGIN
 ASSERT (SELECT deleted_at IS NOT NULL AND occurrence_skipped FROM transactions WHERE id='60000000-0000-0000-0000-000000000002');
 ASSERT (SELECT amount IS NULL AND kind='bill' FROM email_ingest_log WHERE message_id='b2');
 ASSERT (SELECT v->>'status' FROM r WHERE k='b3')='skipped';
 ASSERT (SELECT v->>'status' FROM r WHERE k='b4')='no_recurring_match';
 ASSERT (SELECT amount=5000 AND deleted_at IS NULL FROM transactions WHERE id='60000000-0000-0000-0000-000000000003');
 ASSERT (SELECT v->>'transaction_id' FROM r WHERE k='b5')='60000000-0000-0000-0000-000000000004';
 ASSERT (SELECT v->>'status' FROM r WHERE k='b6')='skipped';
 ASSERT (SELECT amount=8219 AND status='posted' FROM transactions WHERE id='60000000-0000-0000-0000-000000000004');
END $$;

-- one InvoiceCloud sender, two billers whose accounts end alike: kept apart
INSERT INTO recurring_templates(id,user_id,account_id,category_id,description,amount,frequency,start_date)
SELECT ('50000000-0000-0000-0000-00000000000'||n)::uuid,'10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000002','City '||n,100,'monthly',current_date
FROM generate_series(5,6) n;
INSERT INTO transactions(id,user_id,account_id,category_id,amount,description,transaction_date,status,recurring_template_id,recurring_occurrence_date)
SELECT ('60000000-0000-0000-0000-00000000000'||n)::uuid,'10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000002',
  100,'City',current_date+5,'pending',('50000000-0000-0000-0000-00000000000'||n)::uuid,current_date+5
FROM generate_series(5,6) n;
SET LOCAL ROLE authenticated;
INSERT INTO bill_template_mappings(user_id,issuer,account_last4,biller,recurring_template_id) VALUES('10000000-0000-0000-0000-000000000001','invoicecloud','2345','City A','50000000-0000-0000-0000-000000000005');
RESET ROLE;
SET LOCAL ROLE email_ingest;
INSERT INTO r SELECT 'ca',ingest.ingest_bill('10000000-0000-0000-0000-000000000001','ca','invoicecloud','2345',4100,current_date+6,'CITY A');
INSERT INTO r SELECT 'cb',ingest.ingest_bill('10000000-0000-0000-0000-000000000001','cb','invoicecloud','2345',4200,current_date+6,'City B');
RESET ROLE;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 ASSERT (SELECT v->>'status' FROM r WHERE k='ca')='imported';
 ASSERT (SELECT v->>'status' FROM r WHERE k='cb')='unmapped_bill';
END $$;
INSERT INTO bill_template_mappings(user_id,issuer,account_last4,biller,recurring_template_id) VALUES('10000000-0000-0000-0000-000000000001','invoicecloud','2345','City B','50000000-0000-0000-0000-000000000006');
SELECT pg_temp.fails($q$UPDATE bill_template_mappings SET biller='city a' WHERE biller='City B'$q$,'23505');
SELECT retry_email_alerts() \g /dev/null
DO $$ BEGIN
 ASSERT (SELECT amount=4100 FROM transactions WHERE id='60000000-0000-0000-0000-000000000005');
 ASSERT (SELECT amount=4200 FROM transactions WHERE id='60000000-0000-0000-0000-000000000006');
END $$;
RESET ROLE;

-- closed account and cross-user isolation
UPDATE accounts SET closed_at=current_date WHERE id='10000000-0000-0000-0000-000000000001';
SET LOCAL ROLE email_ingest;
INSERT INTO r SELECT 'm7',ingest.ingest_card_alert('10000000-0000-0000-0000-000000000001','m7','wellsfargo','1234',700,current_date,'Z');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"10000000-0000-0000-0000-000000000002","role":"authenticated"}',true) \g /dev/null
DO $$ BEGIN
 ASSERT (SELECT v->>'status' FROM r WHERE k='m7')='account_unavailable';
 ASSERT (SELECT count(*) FROM bill_template_mappings)=0;
 ASSERT (SELECT count(*) FROM email_ingest_log)+(SELECT count(*) FROM alert_card_mappings)+(SELECT count(*) FROM email_ingest_settings)=0;
 ASSERT retry_email_alerts()=0;
END $$;
RESET ROLE;
ROLLBACK;
