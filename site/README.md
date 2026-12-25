# Emulsion landing page

The Emulsion marketing site as a React + TypeScript app, built with Vite.

## Run it

```sh
npm install
npm run dev       # local dev server
npm run build     # production build into dist/
npm run preview   # serve the build locally
```

It lives in `site/` of the Emulsion repo and deploys to GitHub Pages (mowerol.github.io/emulsion) through `.github/workflows/pages.yml` whenever `site/` changes on `main`.

## Before you ship

Edit `src/site.ts`:

- `heroVideo.webm` / `heroVideo.mp4`: the loop from `tools/marketing/hero-ui-video.sh`. The loops live in `public/assets/` and are committed (~1 MB per 10 s at 1920 px; Pages serves them with range requests). Re-recording adds the new files to git history, so keep loops short and lean. Posters are WebP (`cwebp -q 82 -m 6`). The hero plays it muted and looping; until then it shows the Develop screenshot with a "Video placeholder" tag.

`src/components/Film.tsx` lists the Spectral Film stocks and how their images were made; `noiseCompare` in `src/site.ts` does the same for the noise slider. Merging changes to `site/` publishes them, so a page about a new release goes in after that release is out.

Screenshot slots (the dashed boxes) use `<Shot>` in `src/components/LocalAI.tsx` (the Download banner has no image). The Looks switcher shows one photo through each Emulsion look: `collection` in `src/components/Looks.tsx` names `public/assets/looks/<img>-1200.webp` and `-2400.webp` (3:2, WebP from the app's full-size JPEG exports, `cwebp -q 82 -m 6 -resize <w> 0`); a look without an image is left out. Add an image to `public/assets/` and pass `src`, for example `<Shot src="assets/masks.webp" alt="A mask on the sky" placeholder="..." />`.

Paths into `public/` go through `asset()` in `src/site.ts`, because GitHub Pages serves the site under `/emulsion/`. Don't write `/assets/...` directly.

## Where things are

- `src/components/`: one file per section, in page order in `src/App.tsx`
- `src/components/LensEyebrow.tsx`: the animated aperture eyebrow
- `src/styles.css`: all styles, with colour and font tokens at the top
- `src/useReveal.ts`: the fade-up on scroll (marked with `data-reveal` / `data-delay`)
- `public/assets/`: logo and screenshots. The Develop screenshot is WebP, at full size and at 1440px wide.

Animations respect the visitor's reduced-motion setting.
