# Link previews

Run `npm run build:site` in `web` for the public Vercel build. This generates static HTML for each rewrite, validates metadata and copies the versioned PNGs. Use `npm run build` for the embedded CLI bundle, which uses relative URLs and omits the new public cards.

Edit the public copy and colors in `cards.mjs`, and the illustration template in `social-preview.html`. To regenerate the checked-in PNGs, install the web dependencies and use the [browser test setup](../../e2e/offline/README.md) to run `node design/render.cjs` from `web`. The renderer needs Playwright and Chromium. Deployment does not.

Keep previews independent of room membership and private content. A public page only identifies the action. Transfer codes in URL fragments stay in the original link. A preview image or canonical URL must never contain an invitation. Inside JEND, `src/lib/jendLink.ts` recognizes standalone first-party links locally and `src/JendLink.tsx` displays them without requesting metadata from a remote server.
