// Type-level tests: the next/cache functions of Next.js 15 and 16 fit NextCacheBindings.
import { defineFlowContract } from "mutaflow";
import {
  applyFlowContract,
  withFlowContract,
  type NextCacheBindings,
  type NextServerExecutionSummary,
  type NextRevalidateTagProfile,
} from "mutaflow/next/server";

// Next.js 15.5 `next/cache`.
declare function revalidateTag15(tag: string): undefined;
declare function revalidatePath15(originalPath: string, type?: "layout" | "page"): undefined;

// Next.js 16 `next/cache`: the profile is required, and updateTag exists.
type CacheLifeConfig = { expire?: number };
declare function revalidateTag16(tag: string, profile: string | CacheLifeConfig): undefined;
declare function updateTag16(tag: string): undefined;
declare function revalidatePath16(originalPath: string, type?: "layout" | "page"): undefined;

const next15: NextCacheBindings = { revalidateTag: revalidateTag15, revalidatePath: revalidatePath15 };
const next16: NextCacheBindings = {
  revalidateTag: revalidateTag16,
  updateTag: updateTag16,
  revalidatePath: revalidatePath16,
};

const contract = defineFlowContract<{ title: string }, { id: string }>({
  invalidate: ({ result }) => [{ kind: "tag", value: `todos.${result.id}` }],
});

const action = withFlowContract(contract, async (input: { title: string }) => ({ id: input.title }), next16, {
  revalidateProfile: { expire: 60 },
});
const next15Action = withFlowContract(contract, async (input: { title: string }) => ({ id: input.title }), next15);

const profiles: NextRevalidateTagProfile[] = ["max", { expire: 0 }];
// @ts-expect-error a profile is a cacheLife name or { expire }
const badProfile: NextRevalidateTagProfile = 60;

// @ts-expect-error revalidateTag must accept a profile that is not a string
const narrowBindings: NextCacheBindings = { revalidateTag: (_tag: string, _profile: string) => undefined };

export { next15, next16, action, next15Action, profiles, badProfile, narrowBindings };

// applyFlowContract checks the input and the result against the contract.
async function applyInsideSafeAction(parsedInput: { title: string }) {
  const todo = { id: parsedInput.title };
  const summary: NextServerExecutionSummary = await applyFlowContract(contract, parsedInput, todo, next16, { pathType: "page" });
  await applyFlowContract(contract, parsedInput, todo, next15);

  // @ts-expect-error the result must match the contract
  await applyFlowContract(contract, parsedInput, { title: "no id" }, next16);
  // @ts-expect-error the input must match the contract
  await applyFlowContract(contract, { name: "wrong" }, todo, next16);

  return summary;
}
void applyInsideSafeAction;
