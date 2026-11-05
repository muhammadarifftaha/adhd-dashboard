// Single source of truth for the password-strength rule, shared by sign-up, the
// first-run admin setup, the change-password dialog, and the dev seed. Pure (no
// server-only imports) so client components can use it too.

// The usual keyboard symbols that are safe in a password field. Deliberately
// excludes whitespace, quotes, backslash, angle brackets, pipe, semicolon and
// colon, which commonly cause trouble in shells, HTML and copy/paste.
const SYMBOLS = String.raw`!@#$%^&*()_+\-=\[\]{}.,?~`;

/** At least one letter, one digit and one symbol; only letters, digits and SYMBOLS allowed. */
export const PASSWORD_REGEX = new RegExp(
  `^(?=.*[A-Za-z])(?=.*\\d)(?=.*[${SYMBOLS}])[A-Za-z\\d${SYMBOLS}]+$`,
);

export const PASSWORD_MESSAGE =
  "Password must contain at least one letter, one number and one symbol (! @ # $ % ^ & * ( ) _ + - = [ ] { } . , ? ~)";
