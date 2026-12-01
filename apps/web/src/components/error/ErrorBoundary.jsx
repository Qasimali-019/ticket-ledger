import React from 'react';
import { useLocation } from 'react-router-dom';
import ErrorPage from './ErrorPage';

// A page's code that couldn't be downloaded (connection dropped, or a new version was deployed)
const LOAD_FAILED = /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk|ChunkLoadError/i;

class Boundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('[TicketLedger] page crashed:', error, info?.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const offline = (typeof navigator !== 'undefined' && navigator.onLine === false) || LOAD_FAILED.test(String(error?.message || ''));
    return (
      <ErrorPage
        kind={offline ? 'offline' : '500'}
        onRetry={() => window.location.reload()}
        details={import.meta.env.DEV && !offline ? [String(error?.message || error).slice(0, 160)] : []}
      />
    );
  }
}

/** Catches a crashed page and shows the 500 (or offline) screen; moving to another page clears it. */
export default function RouteErrorBoundary({ children }) {
  const { pathname } = useLocation();
  return <Boundary key={pathname}>{children}</Boundary>;
}
