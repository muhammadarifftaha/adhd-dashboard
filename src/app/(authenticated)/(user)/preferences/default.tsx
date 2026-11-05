// `children` is the implicit parallel-route slot of the preferences layout. This page
// has nothing in it (everything lives in the @content slot), but Next needs a
// fallback to render for it on a full page load, or it would answer with a 404.
export default function Default() {
  return null;
}
