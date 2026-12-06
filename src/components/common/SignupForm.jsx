import { useEffect, useState } from 'react';
import { getSignupHealth, signUp } from '../../services/auth';
import { getConnectionErrorMessage, isLikelyConnectionError } from '../../utils/connectionErrors';

function SignupForm({ onSuccess }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [signupEnabled, setSignupEnabled] = useState(true);
  const [healthChecked, setHealthChecked] = useState(false);

  useEffect(() => {
    let active = true;
    getSignupHealth().then((health) => {
      if (active) { setSignupEnabled(health.signupEnabled !== false); setHealthChecked(true); }
    });
    return () => { active = false; };
  }, []);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');
    setMessage('');
    setIsSubmitting(true);

    try {
      const { session, error: signUpError, needsConfirmation } = await signUp({
        email,
        password
      });

      if (signUpError) {
        if (isLikelyConnectionError(signUpError)) {
          setError(getConnectionErrorMessage(signUpError));
          return;
        }
        setError(signUpError.message);
        return;
      }

      if (session) {
        onSuccess?.(session);
        return;
      }

      if (needsConfirmation) setMessage('Check your email to confirm your account, then sign in.');
    } catch (submitError) {
      setError(
        isLikelyConnectionError(submitError)
          ? getConnectionErrorMessage(submitError)
          : submitError?.message || 'Account creation failed. Please try again.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!healthChecked) return <p className="text-sm text-stone-500 dark:text-stone-400">Checking whether account creation is available…</p>;
  if (!signupEnabled) return <p className="rounded-xl border border-stone-200/60 bg-stone-50 p-4 text-sm text-stone-600 dark:border-stone-700 dark:bg-stone-700/50 dark:text-stone-300">Account creation is disabled on this server. Contact your server administrator to request an account.</p>;

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <label className="block text-sm font-medium text-stone-700 dark:text-stone-300" htmlFor="signup-email">
          Email address
        </label>
        <input
          id="signup-email"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="email"
          required
          className="w-full rounded-xl border border-stone-300 bg-stone-50/50 px-4 py-2.5 text-base text-stone-900 placeholder-stone-400 transition-colors focus:border-transparent focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 dark:border-stone-600 dark:bg-stone-700/50 dark:text-stone-100 dark:placeholder-stone-500 dark:focus:bg-stone-700"
          placeholder="you@example.com"
        />
      </div>

      <div className="space-y-1.5">
        <label className="block text-sm font-medium text-stone-700 dark:text-stone-300" htmlFor="signup-password">
          Password
        </label>
        <input
          id="signup-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="new-password"
          minLength={8}
          required
          className="w-full rounded-xl border border-stone-300 bg-stone-50/50 px-4 py-2.5 text-base text-stone-900 placeholder-stone-400 transition-colors focus:border-transparent focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 dark:border-stone-600 dark:bg-stone-700/50 dark:text-stone-100 dark:placeholder-stone-500 dark:focus:bg-stone-700"
          placeholder="Create a password (8+ characters)"
        />
        <p className="text-xs text-stone-400 dark:text-stone-400">Use at least 8 characters for a stronger account.</p>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 dark:border-red-800 dark:bg-red-950">
          <p className="text-sm font-medium text-red-700 dark:text-red-400">
            <span className="mr-1.5">⚠</span>{error}
          </p>
        </div>
      )}

      {message && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-800 dark:bg-emerald-950">
          <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
            <span className="mr-1.5">✓</span>{message}
          </p>
        </div>
      )}

      <button
        type="submit"
        disabled={isSubmitting}
        className="w-full rounded-xl bg-amber-500 px-6 py-2.5 text-sm font-semibold text-stone-950 shadow-md shadow-amber-200/50 transition-all hover:bg-amber-600 hover:shadow-lg hover:shadow-amber-200/50 focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-2 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none dark:shadow-none dark:hover:shadow-none dark:hover:shadow-amber-900/30"
      >
        {isSubmitting ? 'Creating account...' : 'Create account'}
      </button>
    </form>
  );
}

export default SignupForm;
