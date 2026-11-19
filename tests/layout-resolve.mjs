// Node resolution hook: the app is built by Vite (extensionless relative TS
// imports), but `node --test` needs the `.ts` suffix spelled out.
//
//   node --import ./tests/layout-resolve.mjs --test tests/layout.test.mts
import { registerHooks } from "node:module";

const isRelativeTs = (spec) => /^\.\.?\/.*[^/]$/.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec);

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (!isRelativeTs(specifier)) throw err;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});
