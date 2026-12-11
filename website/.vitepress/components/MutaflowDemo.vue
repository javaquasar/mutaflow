<script setup>
// The demo is a React app: it is loaded in the browser only, after the page
// is shown, so the static build and the other pages do not include React.
import { onBeforeUnmount, onMounted, ref } from "vue";

const element = ref(null);
const failed = ref(false);
let unmount;

onMounted(async () => {
  try {
    const { mount } = await import("../demo/main.tsx");
    unmount = mount(element.value);
  } catch (error) {
    console.error(error);
    failed.value = true;
  }
});

onBeforeUnmount(() => unmount?.());
</script>

<template>
  <div class="vp-raw">
    <p v-if="failed">The demo could not be loaded. See the browser console.</p>
    <div ref="element" data-testid="mutaflow-demo"></div>
  </div>
</template>

<style scoped>
/* Holds the demo's place while React loads, so the text under it does not
   jump down when it appears (a layout shift of 0.24 on a desktop). */
[data-testid="mutaflow-demo"]:empty {
  min-height: 1150px;
}
</style>
