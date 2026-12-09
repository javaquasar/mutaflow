# mutaflow on React Native and Expo

[src/App.tsx](src/App.tsx) is a screen that toggles todos with an outbox in AsyncStorage (or MMKV), flushed when NetInfo reports the network back or the app returns to the foreground.

This project checks `mutaflow/react-native` against the real packages, without a device:

- `npm run typecheck`: the example against the types of `@react-native-async-storage/async-storage` 3, `@react-native-community/netinfo` 12 and `react-native-mmkv` 4.
- `npm test`: the outbox against the in-memory mocks those packages ship for tests, with no `navigator.locks`, `BroadcastChannel` or IndexedDB, as on Hermes.

`react-native` itself is not installed (`.npmrc` sets `legacy-peer-deps`); `src/react-native.d.ts` declares the few parts the screen uses. CI runs both checks (`.github/workflows/ci.yml`, job `react-native`).

```sh
npm run build          # in the repository root
cd examples/react-native
npm ci
npm run check
```

What this does not cover: running on a device or in Expo Go. In an app, import `react-native-get-random-values` first, or mutation ids come from `Math.random` (mutaflow warns).
