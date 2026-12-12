# Containers and local models

## Docker and OrbStack

- Docker Desktop keeps one disk image in `~/Library/Containers/com.docker.docker`, and it grows over time. When Docker is running, the scan lists `docker system prune -f` for a yes. That removes stopped containers, unused networks and dangling images. Running containers are untouched.
- When Docker is not running, the folder can still take 10 to 20 GB. If the user no longer uses Docker, suggest quitting it and choosing "Clean / Purge data" in Docker Desktop's Troubleshoot menu, or uninstalling it. Do not delete the folder directly, because Docker manages it.
- OrbStack keeps its data in `~/.orbstack`. Suggest `orb prune` or the app's cleanup.

## LM Studio and Ollama

- Models are large (2 to 10 GB each) and are downloaded again on demand.
- LM Studio: `~/.lmstudio/models`. List each model with its size and last use, and suggest deleting unused ones from the app's My Models page.
- Ollama: run `ollama list` to show models and `ollama rm <model>` to remove one, with a yes.
- These are never removed automatically, because a missing model only shows up when the user next needs it offline.
