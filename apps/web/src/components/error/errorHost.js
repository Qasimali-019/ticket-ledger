import { createContext, useContext } from 'react';

/**
 * Set by DashShell around console pages: an error page inside it asks the shell to step aside.
 * `console`: the person has a console (organizer studio, admin console, gate console), so the error page sits
 * in the dark sidebar layout; otherwise the shell renders the error page alone and it brings its own header.
 * `take(true | false)`: the error page is showing / gone.
 */
export const ErrorHostContext = createContext(null);
export const useErrorHost = () => useContext(ErrorHostContext);
