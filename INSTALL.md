# Installing GENie (Beginner's Guide)

This guide assumes you've never used git, Node, or a terminal. Follow it top to
bottom and you'll be generating images and video in about 10 minutes. Windows steps
first; Mac steps are at the bottom.

There are only four real steps:

1. Install Node.js (the thing that runs the app)
2. Download this project
3. Add your API key
4. Start the app

---

## Windows

### Step 1 — Install Node.js

Node.js is the program that runs this app. Installing it is like installing any
other program:

1. Go to <https://nodejs.org>
2. Click the big green **LTS** download button (LTS means the stable version)
3. Open the downloaded file and click **Next** through the installer. The
   default options are all fine — you don't need to change anything.

### Step 2 — Download this project

You do **not** need git. GitHub lets you download the project as a regular zip file:

1. On this project's GitHub page (where you're probably reading this), find the
   green **`<> Code`** button near the top right of the file list
2. Click it, then click **Download ZIP**
3. Open your **Downloads** folder, right-click the zip file, and choose
   **Extract All…** → **Extract**
4. You now have a normal folder containing the app. Move it wherever you like —
   your Documents folder is a fine home. Open the folder — you should see files
   like `server.js` and `README.md` inside. (If you only see another single
   folder, open that one — that's the real project folder.)

### Step 3 — Open a terminal in the project folder

The "terminal" is just a window where you type commands. You need it open **in
the project folder**:

1. Open the project folder in File Explorer (the one containing `server.js`)
2. Right-click on any **empty space** inside the folder (not on a file) and
   choose **Open in Terminal**

   *Don't see that option?* Click the **address bar** at the top of File
   Explorer (where the folder path is shown), type `cmd`, and press **Enter**.
   Either way a dark window opens — that's the terminal.

### Step 4 — Install the app's dependencies

In the terminal window, type this and press **Enter**:

```
npm install
```

This downloads the small libraries the app needs. It takes under a minute.
(If you get an error like `'npm' is not recognized`, Node.js didn't install
properly — close the terminal, reinstall Node from Step 1, then open a new
terminal and try again.)

### Step 5 — Your API key (optional — do this once the app is open)

There is no settings file to edit. The kie.ai **cloud** models need an account and an
API key (the key is like a password that also tracks your credit balance); your own
ComfyUI workflows don't. Once the app is open in your browser (Step 6):

1. Go to <https://kie.ai/api-key>, create an account if needed, and copy your
   API key
2. In GENie, click **⚙ Settings** (top right), then **Online providers**
3. Paste the key under **kie.ai** and click **Save**

The same window is where you tell GENie about your ComfyUI (**Image / Video**) and
your LLM servers (**LLM**).

> ⚠️ Your key is money — anyone who has it can spend your kie.ai credits.
> Don't share it or post screenshots of it.

### Step 6 — Start the app

In the terminal:

```
npm start
```

You'll see `GENie running: http://localhost:3000`. Open your web browser
and go to:

**<http://localhost:3000>**

That's it — you're running. 🎬

### Optional — Install ffmpeg (for the ✂ Video editor)

You can skip this; everything else works without it. To trim and join videos with
**✂ Video editor**, open a terminal and run:

```
winget install Gyan.FFmpeg
```

Then close the terminal, open a new one (Step 3) and run `npm start` again. More
options are in [docs/FFMPEG.md](docs/FFMPEG.md).

### Everyday use (after the first install)

- **To start the app:** open the terminal in the project folder (Step 3) and
  run `npm start`
- **To stop it:** click the terminal window and press **Ctrl+C** (or just close
  the terminal window)
- The terminal window must stay open while you use the app. Generated videos
  are saved in the `output` folder inside the project.

---

## Mac

Same four ideas, slightly different clicks:

1. **Install Node.js** — go to <https://nodejs.org>, download the **LTS**
   installer (.pkg), open it, and click Continue through the defaults.
2. **Download the project** — on the GitHub page, green **`<> Code`** button →
   **Download ZIP**. Double-click the zip in Downloads to extract it, and move
   the folder somewhere like Documents.
3. **Open Terminal in the folder** — open the **Terminal** app (press Cmd+Space,
   type `terminal`, press Enter). Type `cd ` (with a space after it), then
   **drag the project folder** from Finder onto the Terminal window — it fills
   in the path for you. Press **Enter**.
4. **Install and configure** — run these commands one at a time:

   ```
   npm install
   ```

5. **Start it** — run `npm start`, then open <http://localhost:3000> in your
   browser. Stop it later with **Ctrl+C** in the Terminal. To use the kie.ai cloud
   models, click **⚙ Settings** (top right) → **Online providers** and paste your key
   from <https://kie.ai/api-key>.
6. **Optional: ffmpeg** — for the **✂ Video editor**, install
   [Homebrew](https://brew.sh) and run `brew install ffmpeg`, then start GENie
   again from a new Terminal window. See [docs/FFMPEG.md](docs/FFMPEG.md).

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `'npm' is not recognized` / `command not found: npm` | Node.js isn't installed (or the terminal was open during install). Reinstall from <https://nodejs.org>, then open a **new** terminal. |
| The kie.ai models are greyed out | No key has been saved yet — open **⚙ Settings → Online providers**, paste your key and Save. (Without a key the app still runs ComfyUI workflows.) |
| `EADDRINUSE: address already in use` | The app is already running in another window, or something else is using port 3000. Close other terminals, or copy `.env.example` to `.env` and change `PORT=3000` to `PORT=3001` (then browse to localhost:3001). |
| Red "Server not reachable" banner in the browser | The terminal running `npm start` was closed. Start it again (Everyday use, above). |
| ✂ Video editor says "ffmpeg was not found" | ffmpeg isn't installed, or the app was started before you installed it. See [docs/FFMPEG.md](docs/FFMPEG.md), then start the app from a **new** terminal. |
| A generation fails with "Insufficient credits" | Your kie.ai account is out of credits — top up at <https://kie.ai>. |

## Updating to a newer version

If you downloaded the ZIP, you can unzip the new version straight over your app
folder: your key, settings, history, media and other personal files aren't part of
the download, so nothing of yours is replaced.

1. Stop the app, download the ZIP again and unzip it in Downloads.
2. Copy the **contents** of the unzipped folder (the one containing `server.js`) into
   your app folder, replacing files when asked. On a Mac, don't drag folders over in
   Finder (its Replace deletes the old folder first); run
   `ditto ~/Downloads/genie-ui-main .` in Terminal from your app folder instead.
3. Run `npm install` once, then `npm start` as usual.

The README's [Updating to a newer version](README.md#updating-to-a-newer-version-complete-beginner)
has the details, the full list of personal files, and how to update into a fresh
folder instead.

## One last thing

This is free hobby software, provided **as is, with no warranty, at your own
risk** — see the [License & Disclaimer](README.md#license--disclaimer) in the
README. In short: you're responsible for your own computer, your kie.ai
credits and what they get spent on, whatever you create with the app, and
keeping your API key secret.
