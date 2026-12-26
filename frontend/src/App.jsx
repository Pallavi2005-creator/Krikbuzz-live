import { Component, useEffect, useRef } from 'react';
import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth.jsx';
import { offline } from './lib/storage.js';
import Footer from './components/Footer.jsx';
import AuthPage from './pages/AuthPage.jsx';
import MatchList from './pages/MatchList.jsx';
import MatchCentre from './pages/MatchCentre.jsx';

function Header() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const next = ['/login', '/signup'].includes(pathname) ? '' : `?next=${encodeURIComponent(pathname)}`;
  return (
    <header className="site-header">
      <div className="wrap">
      <Link to="/" className="brand"><span className="brand-ball" aria-hidden="true" />Krikbuzz Live</Link>
      <nav aria-label="Main" className="main-nav">
        <NavLink to="/" end>Matches</NavLink>
        <NavLink to="/match/demo">Match centre</NavLink>
      </nav>
      <nav aria-label="Account" className="account">
        {user ? (
          <>
            <span className="user-name">{user.name}</span>
            <button type="button" className="quiet" onClick={logout}>Log out</button>
          </>
        ) : (
          <>
            <Link to={`/login${next}`}>Log in</Link>
            <Link to={`/signup${next}`} className="button small">Sign up</Link>
          </>
        )}
      </nav>
      </div>
    </header>
  );
}

/** A bug in one page must not leave a blank screen. */
class ErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="block message" role="alert">
        <h1>This page stopped working</h1>
        <p>Reloading usually fixes it. The match itself is not affected.</p>
        <button type="button" onClick={() => offline.clear().then(() => window.location.reload())}>Reload</button>
      </section>
    );
  }
}

function NotFound() {
  return (
    <section className="block message">
      <h1>Page not found</h1>
      <p>This address does not lead anywhere.</p>
      <Link to="/" className="button">See matches</Link>
    </section>
  );
}

export default function App() {
  const { pathname } = useLocation();
  const main = useRef(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else main.current.focus(); // tells screen readers the page changed
    window.scrollTo(0, 0);
  }, [pathname]);
  return (
    <AuthProvider>
      <a href="#main" className="skip-link">Skip to content</a>
      <Header />
      <main id="main" ref={main} tabIndex={-1}>
        <ErrorBoundary key={pathname}>
        <Routes>
          <Route path="/" element={<MatchList />} />
          <Route path="/match/:id" element={<MatchCentre />} />
          <Route path="/login" element={<AuthPage key="login" mode="login" />} />
          <Route path="/signup" element={<AuthPage key="signup" mode="signup" />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
        </ErrorBoundary>
      </main>
      <Footer />
    </AuthProvider>
  );
}
