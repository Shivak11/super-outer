# Mobile development

## Xcode and simulators

- `~/Library/Developer/Xcode/DerivedData`: build output that Xcode rebuilds. It is removed in the quick tidy.
- `~/Library/Developer/Xcode/iOS DeviceSupport`: support files copied from each iPhone that was connected. All but the newest version are removed. Xcode copies them again when that phone connects, which takes a few minutes.
- `~/Library/Developer/CoreSimulator/Devices`: each simulator keeps the apps and data installed on it, including development builds of the user's app. `xcrun simctl delete unavailable` removes simulators whose iOS version is gone. To clear app builds from the remaining simulators, suggest `xcrun simctl erase all` with a yes. This resets every simulator to factory state and needs the simulators shut down.
- iOS runtime images (`xcrun simctl runtime list`) take 8 GB or more each. Keep the one the projects target, and suggest deleting older ones through Xcode > Settings > Components.

## Android and Expo

- `~/.gradle/caches`: Gradle downloads, which are rebuilt on the next build. List them when large.
- `~/Library/Android/sdk/system-images`: emulator images, often several GB each. Suggest removing unused ones in Android Studio's SDK Manager.
- `android/build`, `android/app/build` and `ios/build` inside a project are build output. They are removed as rebuildable folders when the project is idle for a month.
- `.expo` and `node_modules` follow the same rule.
