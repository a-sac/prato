// Safari's password-manager hint (spec 011d, AC1). Not in React's types; Chromium ignores it.
import 'react';

declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- must match React's declaration
  interface InputHTMLAttributes<T> {
    passwordrules?: string | undefined;
  }
}
