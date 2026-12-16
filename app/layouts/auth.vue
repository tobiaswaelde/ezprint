<template>
  <main class="h-full overflow-y-auto bg-muted">
    <div class="grid min-h-full place-items-center p-4">
      <UCard :class="['w-full', route.path === '/setup' ? 'max-w-3xl' : 'max-w-md']">
        <slot />
      </UCard>
    </div>
  </main>
</template>

<script setup lang="ts">
const route = useRoute();
</script>
