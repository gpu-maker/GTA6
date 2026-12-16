# Port Meridian

An open-world city game that runs in the browser, built with Three.js and Jolt Physics.

## Play it on your computer

1. Unzip the download.
2. Double-click **index.html**. It opens in your web browser and the game starts loading.

That's it: no web server and no install. `index.html` loads `game.js` from the same folder, so keep those two files together. The game needs a browser with WebGL (any recent Chrome, Edge, Firefox or Safari).

The fonts come from Google Fonts when you're online. Offline, the game uses your system fonts and everything else still works.

## Put it on GitHub Pages

1. On github.com, create a new repository, for example `port-meridian`. Pages on a private repository needs a paid GitHub plan, so a public one is easiest.
2. Choose **Add file → Upload files** and drag in **index.html** and **game.js** (add `README.md`, `LICENSES.txt` and the `source` folder too if you like; the game doesn't need them). Click **Commit changes**.
3. Go to **Settings → Pages**. Under **Build and deployment**, set **Source** to **Deploy from a branch**, choose **main** and **/ (root)**, and click **Save**.
4. After a minute or two (the first deploy can take up to 10), the page shows your game's address, for example `https://your-name.github.io/port-meridian/`.

## The story: Low Tide

Jonah Vale comes home to Port Meridian after five years away. The waterfront is being bought up by Augustin Kade, whose money comes with a street crew (the Tidewater boys) and a police lieutenant on the payroll. Five chapters:

1. **Homecoming** (Rosa): drive Rosa home and hear what's changed.
2. **Collection Day** (Rosa): take her freight yard back from the Tidewater crew.
3. **The Ledger** (Dee): stop Kade's courier van and grab his payment ledger.
4. **Burned** (Vinnie): the ledger names a dirty cop. Outrun his raid.
5. **Low Tide** (Rosa): settle it with Kade at the end of the pier.

Walk up to the gold marker (the story character waiting there) to start the next chapter. In cutscenes, Enter, Space, E or a click moves to the next line. Progress is saved in your browser. To play the story again from the start, open the browser console and run `PM.story.chapter(0)`.

The story code is in `source/src/story.js`. Dialogue, places and pay are near the top of that file.

## What's in the folder

- `index.html`: the page. Open this to play.
- `game.js`: the whole game in one file, including Three.js and the Jolt physics engine.
- `LICENSES.txt`: the licences for Three.js and JoltPhysics.js (both MIT).
- `source/`: the readable code (`source/src`), the libraries (`source/lib`) and `build.mjs`, for changing the game. After editing files in `source/src`, run `npm i esbuild` and then `node build.mjs` inside `source/` to rebuild `game.js`. `source/JOLT-CHANGES.md` explains the physics and car hits.
- If the game can't start, the page shows the reason on screen.
