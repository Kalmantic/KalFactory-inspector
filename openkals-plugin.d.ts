declare module "@openkals/plugin" {
  export interface PluginContext {
    handle<Input extends object>(
      contract: { name: string },
      handler: (
        input: Input,
        context?: { host?: { home: string; pluginId: string; installationId: string } },
      ) => Promise<unknown>,
    ): void;
  }
}

declare module "@openkals/plugin/server" {
  export function defineRpc<Definition extends { name: string }>(
    definition: Definition,
  ): Definition;
}
