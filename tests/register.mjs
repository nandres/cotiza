import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Node's built-in TypeScript stripping, with the same extension resolution as Vite.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context); }
    catch (error) {
      if (specifier.startsWith('.') && context.parentURL && !/\.[a-z]+$/i.test(specifier)) {
        const target = new URL(`${specifier}.ts`, context.parentURL);
        if (existsSync(fileURLToPath(target))) return nextResolve(target.href, context);
      }
      throw error;
    }
  },
});
