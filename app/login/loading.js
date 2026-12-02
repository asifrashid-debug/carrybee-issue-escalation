export default function LoginLoading() {
  return (
    <div role="status" aria-live="polite" aria-label="Loading sign in page" className="login-loading">
      <span className="login-loading__indicator" aria-hidden="true" />
      <span>Loading sign in…</span>
    </div>
  );
}
