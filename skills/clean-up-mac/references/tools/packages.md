# Package managers and languages

Each cache is cleared with the tool's own command, which knows what is safe to remove. Running projects keep working, because these commands do not touch installed project folders.

| Tool | Command | Notes |
|---|---|---|
| Homebrew | `brew cleanup --prune=all` | Removes old downloads and old versions of installed formulae. |
| npm | `npm cache clean --force` | Clears the download cache. `~/.npm/_npx` holds tools run with `npx`, and some running tool servers start from it, so it is left alone. |
| pnpm | `pnpm store prune` | Removes packages no project uses. |
| yarn | `yarn cache clean` | |
| bun | `bun pm cache rm` | |
| uv | `uv cache prune` | Removes unused entries only. A full `uv cache clean` can break tool servers that run through `uvx`, so suggest it only after the agent apps are closed. |
| pip | `pip3 cache purge` | |
| Go | `go clean -cache` | Build cache only. Downloaded modules stay. |
| CocoaPods | `pod cache clean --all` | |
| Rust | none automatic | `~/.cargo/registry` can be large. Suggest `cargo cache -a` if the user has cargo-cache installed. |
| conda | none automatic | Suggest `conda clean --all` with a yes, because it removes unused environments' packages. |

## Project folders

In projects idle for 30 days, the installed folders are removed when the project's manifest shows how to rebuild them:

| Folder | Removed when the project has | Rebuild with |
|---|---|---|
| `node_modules`, `.next`, `.turbo` | `package.json` | `npm install` (or pnpm, yarn or bun, matching the lockfile) |
| `.expo` | `package.json` or `app.json` | `npx expo start` recreates it |
| `.venv`, `venv` | `pyproject.toml`, `requirements.txt`, `setup.py` or `uv.lock` | `uv sync` or `pip install -r requirements.txt` |
| `Pods` | `Podfile` | `pod install` |
| `.gradle` | a Gradle build file | the next build |
| `__pycache__`, `.pytest_cache`, `DerivedData` | always | recreated on the next run |
