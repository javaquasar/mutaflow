// react-native itself is not installed here (it is large, and only the
// packages above are under test): the few parts App.tsx uses.
declare module "react-native" {
  import type { ReactNode } from "react";
  export const AppState: {
    addEventListener(
      type: "change",
      listener: (state: "active" | "background" | "inactive" | "unknown" | "extension") => void,
    ): { remove(): void };
  };
  export function Text(props: { children?: ReactNode }): ReactNode;
  export function Pressable(props: { onPress?: () => void; children?: ReactNode }): ReactNode;
  export function View(props: { children?: ReactNode }): ReactNode;
}
