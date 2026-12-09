// The parts of the React Native modules the example uses, so it type-checks
// without installing React Native here. In an app, the packages bring their own types.
declare module "@react-native-async-storage/async-storage" {
  const AsyncStorage: {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
    removeItem(key: string): Promise<void>;
    getAllKeys(): Promise<readonly string[]>;
    multiGet(keys: readonly string[]): Promise<readonly (readonly [string, string | null])[]>;
  };
  export default AsyncStorage;
}

declare module "@react-native-community/netinfo" {
  type NetInfoState = { isConnected: boolean | null; isInternetReachable: boolean | null };
  const NetInfo: { addEventListener(listener: (state: NetInfoState) => void): () => void };
  export default NetInfo;
}

declare module "react-native" {
  import type { ReactNode } from "react";
  export const AppState: { addEventListener(type: "change", listener: (state: string) => void): { remove(): void } };
  export function Text(props: { children?: ReactNode }): ReactNode;
  export function Pressable(props: { onPress?: () => void; children?: ReactNode }): ReactNode;
  export function View(props: { children?: ReactNode }): ReactNode;
}
