import React from 'react';
import ErrorPage from '../components/error/ErrorPage';

/**
 * 404: any address the app doesn't know. A full page under the site header; inside a console (unknown
 * /admin/... or /organizer/... address) it sits in the console's sidebar layout.
 */
export default function NotFound() {
  return <ErrorPage kind="404" />;
}
