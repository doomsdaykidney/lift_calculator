# Lift Calculator

An offline-capable web app for turning a **FitNotes iOS** CSV export into your next 6-session training block (with Home and Work gym targets, warmup sets, 3-month progress trends, and one-tap FitNotes workout JSON export).

Everything runs locally in your browser—no backend or account required.

## Features

- **FitNotes CSV Import**: Parses full multi-year FitNotes exports locally and saves a compact summary to `localStorage` for offline use.
- **Recent Summary & Trends**: Shows the last 5 best sets per lift (3 most recent selected by default), Training Max (Brzycki formula), recent 5-point moving average trend badges, and optional interactive 3-month progress charts.
- **6-Session Training Block**: Alternates **Bench & Deadlift** (with optional **Barbell Row**) and **OHP & Squat** across **Volume**, **Middle**, and **Heavy** phases, with configurable Starting Day, Working Set RPE (6–9), Match Final Set Reps, and conservative downward rounding for both Home (`1 kg` barbell / `1.5 kg` adjustable dumbbells) and Work (`2.5 kg`) gyms.
- **FitNotes JSON Export**: One-tap **Copy Home** and **Copy Work** buttons (plus optional **Quick Copy** buttons above Recent Summary) formatted for FitNotes iOS **Import Workout**, including warmups and workout notes with the session name, working sets, and Training Maxes.

## Live Site

https://doomsdaykidney.github.io/lift_calculator/

## Local Development

Run the local server script from the project root:

```bash
./serve.sh
```

Then open http://localhost:8000 in your browser (or pass a custom port, e.g. `./serve.sh 3000`).

## GitHub Pages Setup

1. Push to `main`.
2. In your GitHub repository, go to **Settings → Pages**.
3. Under **Build and deployment → Source**, select **Deploy from a branch**.
4. Choose `main` and `/ (root)`, then click **Save**.
