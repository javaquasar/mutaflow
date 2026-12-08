/**
 * ESLint rules for Mutaflow. Flat config:
 *
 * ```js
 * // eslint.config.js
 * import mutaflow from "@mutaflow/eslint-plugin";
 *
 * export default [
 *   mutaflow.configs.recommended,
 * ];
 * ```
 *
 * The rules read the syntax only, so they work on JavaScript and, with
 * `@typescript-eslint/parser`, on TypeScript.
 */

// Minimal ESTree and rule types: the package does not depend on @types/eslint.
type Node = { type: string; parent?: Node; [key: string]: any };

type RuleContext = {
  options: any[];
  report(descriptor: { node: Node; messageId: string; data?: Record<string, string> }): void;
  sourceCode?: { ast: Node };
  getSourceCode?: () => { ast: Node };
};

export type RuleModule = {
  meta: {
    type: "problem" | "suggestion";
    docs: { description: string; url?: string };
    messages: Record<string, string>;
    schema: unknown[];
  };
  create(context: RuleContext): Record<string, (node: any) => void>;
};

const DOCS = "https://github.com/javaquasar/mutaflow/tree/main/packages/eslint-plugin#";

/** The wrappers that give a server action a contract. */
const CONTRACT_WRAPPERS = ["createMutationAction", "withFlowContract", "createBatchAction", "createMutationHandler"];

function calleeName(node: Node | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === "Identifier") return node.name;
  // ns.createMutationAction(...)
  if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") return node.property.name;
  return undefined;
}

/** Looks through `await`, `as`, `satisfies` and `!` to the expression beneath. */
function unwrap(node: Node | undefined): Node | undefined {
  let current = node;

  while (current && ["AwaitExpression", "TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "ParenthesizedExpression"].includes(current.type)) {
    current = current.type === "AwaitExpression" ? current.argument : current.expression;
  }

  return current;
}

function propertyName(property: Node): string | undefined {
  if (property.type !== "Property" || property.computed) return undefined;
  if (property.key.type === "Identifier") return property.key.name;
  if (property.key.type === "Literal" && typeof property.key.value === "string") return property.key.value;
  return undefined;
}

function findProperty(object: Node, name: string): Node | undefined {
  return object.properties.find((property: Node) => propertyName(property) === name);
}

function isStringLike(node: Node | undefined): boolean {
  const value = unwrap(node);
  return Boolean(value && ((value.type === "Literal" && typeof value.value === "string") || value.type === "TemplateLiteral"));
}

function programOf(context: RuleContext): Node {
  return (context.sourceCode ?? context.getSourceCode!()).ast;
}

function hasUseServer(program: Node): boolean {
  for (const statement of program.body as Node[]) {
    if (statement.type !== "ExpressionStatement" || typeof statement.directive !== "string") {
      return false;
    }
    if (statement.directive === "use server") {
      return true;
    }
  }
  return false;
}

/**
 * In a `"use server"` module, every exported action must be wrapped in
 * `createMutationAction(...)` (or `withFlowContract`, `createBatchAction`):
 * a bare async function invalidates nothing, has no schema and no
 * idempotency, and the client cannot see its contract.
 */
const serverActionContract: RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Require a Mutaflow contract on exported server actions", url: `${DOCS}server-action-contract` },
    messages: {
      missing: "The server action \"{{name}}\" has no contract: export createMutationAction(mutation, handler, cache) instead of a bare function.",
    },
    schema: [{
      type: "object",
      properties: {
        allow: { type: "array", items: { type: "string" } },
        wrappers: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    }],
  },
  create(context) {
    const options = context.options[0] ?? {};
    const allow = new Set<string>(options.allow ?? []);
    const wrappers = new Set<string>([...CONTRACT_WRAPPERS, ...(options.wrappers ?? [])]);
    let active = false;

    const isFunction = (node: Node | undefined) => Boolean(node && ["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(node.type));
    const isWrapped = (node: Node | undefined) => {
      const value = unwrap(node);
      return Boolean(value && value.type === "CallExpression" && wrappers.has(calleeName(value.callee) ?? ""));
    };
    const check = (name: string, node: Node, init: Node | undefined) => {
      if (!allow.has(name) && isFunction(init) && !isWrapped(init)) {
        context.report({ node, messageId: "missing", data: { name } });
      }
    };

    return {
      Program(program: Node) {
        active = hasUseServer(program);
      },
      ExportNamedDeclaration(node: Node) {
        if (!active || !node.declaration) return;
        const declaration = node.declaration;

        if (declaration.type === "FunctionDeclaration" && declaration.id) {
          check(declaration.id.name, declaration.id, declaration);
        }

        if (declaration.type === "VariableDeclaration") {
          for (const declarator of declaration.declarations as Node[]) {
            if (declarator.id.type === "Identifier") {
              check(declarator.id.name, declarator.id, unwrap(declarator.init));
            }
          }
        }
      },
      ExportDefaultDeclaration(node: Node) {
        if (active && isFunction(node.declaration)) {
          check("default", node, node.declaration);
        }
      },
    };
  },
};

/** The position of the options argument, by wrapper. */
const OPTIONS_INDEX: Record<string, number> = { createMutationAction: 3, withFlowContract: 3, createMutationHandler: 2 };

/**
 * A write must be safe to retry: the client retries and the outbox sends
 * again after a lost answer. Each `createMutationAction` /
 * `withFlowContract` / `createMutationHandler` needs `idempotency` (the
 * same mutation id runs once) or `precondition` (a stale version is a
 * conflict). Options that are not an object literal are not checked.
 */
const idempotentWrites: RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Require idempotency or a version precondition on Mutaflow server writes", url: `${DOCS}idempotent-writes` },
    messages: {
      missing: "{{wrapper}} has neither idempotency nor precondition: a retry after a lost answer applies the change twice.",
    },
    schema: [{
      type: "object",
      properties: { allow: { type: "array", items: { type: "string" } } },
      additionalProperties: false,
    }],
  },
  create(context) {
    const allow = new Set<string>(context.options[0]?.allow ?? []);

    return {
      CallExpression(node: Node) {
        const wrapper = calleeName(node.callee);
        if (!wrapper || OPTIONS_INDEX[wrapper] === undefined) return;

        const first = unwrap(node.arguments[0]);
        if (first?.type === "Identifier" && allow.has(first.name)) return;

        const options = unwrap(node.arguments[OPTIONS_INDEX[wrapper]]);

        if (options && options.type !== "ObjectExpression") return; // a variable: not checked
        if (options?.properties.some((property: Node) => property.type === "SpreadElement")) return;
        if (options && (findProperty(options, "idempotency") || findProperty(options, "precondition"))) return;

        context.report({ node: node.callee, messageId: "missing", data: { wrapper } });
      },
    };
  },
};

const TAG_FUNCTIONS = new Set(["revalidateTag", "updateTag", "cacheTag", "unstable_expireTag"]);

/**
 * Cache tags come from the registry (`defineTags` / `createInvalidationRegistry`,
 * `cacheTags(...)` on the read side): a typo in a string tag invalidates
 * nothing, and the coverage check cannot see it.
 */
const noStringTags: RuleModule = {
  meta: {
    type: "suggestion",
    docs: { description: "Use the tag registry instead of string cache tags", url: `${DOCS}no-string-tags` },
    messages: {
      call: "{{fn}}(\"...\") with a string: use a tag from the registry, e.g. {{fn}}(...cacheTags(tags.todos.list())).",
      entry: "A tag written as { kind: \"tag\", value: \"...\" }: use a tag from the registry, e.g. tags.todos.list().",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node: Node) {
        const fn = calleeName(node.callee);
        if (fn && TAG_FUNCTIONS.has(fn) && node.arguments.some((argument: Node) => isStringLike(argument))) {
          context.report({ node, messageId: "call", data: { fn } });
        }
      },
      ObjectExpression(node: Node) {
        const kind = findProperty(node, "kind");
        const value = findProperty(node, "value");
        if (kind && value && unwrap(kind.value)?.value === "tag" && isStringLike(value.value)) {
          context.report({ node, messageId: "entry" });
        }
      },
    };
  },
};

/**
 * Every flow needs a stable `name`: the outbox finds queued runs by it after
 * a reload, the scheduler and tabs share queues by it, and recordings,
 * faults and devtools show it. A function's name is lost when minified.
 */
const flowName: RuleModule = {
  meta: {
    type: "problem",
    docs: { description: "Require a stable string name on createFlow", url: `${DOCS}flow-name` },
    messages: {
      missing: "createFlow without a name: give it name: \"renameTodo\"; the outbox, tabs and recordings find flows by name.",
      unstable: "The flow name must be a string literal: a computed name changes between builds and reloads.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node: Node) {
        if (calleeName(node.callee) !== "createFlow") return;
        const config = unwrap(node.arguments[0]);
        if (!config || config.type !== "ObjectExpression") return;
        if (config.properties.some((property: Node) => property.type === "SpreadElement")) return;

        const name = findProperty(config, "name");
        if (!name) {
          context.report({ node: node.callee, messageId: "missing" });
          return;
        }

        const value = unwrap(name.value);
        const stable = value?.type === "Literal" && typeof value.value === "string" && value.value.length > 0
          || value?.type === "TemplateLiteral" && value.expressions.length === 0;
        if (!stable) {
          context.report({ node: name, messageId: "unstable" });
        }
      },
    };
  },
};

export const rules: Record<string, RuleModule> = {
  "server-action-contract": serverActionContract,
  "idempotent-writes": idempotentWrites,
  "no-string-tags": noStringTags,
  "flow-name": flowName,
};

const plugin = {
  meta: { name: "@mutaflow/eslint-plugin", version: "0.5.0" },
  rules,
  configs: {} as Record<string, { name?: string; plugins: Record<string, unknown>; rules: Record<string, "error" | "warn"> }>,
};

plugin.configs.recommended = {
  name: "mutaflow/recommended",
  plugins: { mutaflow: plugin },
  rules: {
    "mutaflow/server-action-contract": "error",
    "mutaflow/idempotent-writes": "error",
    "mutaflow/no-string-tags": "warn",
    "mutaflow/flow-name": "error",
  },
};

export default plugin;
