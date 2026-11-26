import globals from "globals";
import base from "./eslint.config.js";

/** Shared config + browser globals, for the Next.js app. */
export default [...base, { ignores: [".next/**", "next-env.d.ts"] }, { languageOptions: { globals: { ...globals.browser } } }];
