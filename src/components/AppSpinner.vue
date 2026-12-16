<script setup lang="ts">
import IconLoader from '~icons/lucide/loader-circle'
</script>

<template>
  <!-- Size it with a class. The text beside it, or the status around it, says what is loading. -->
  <IconLoader class="shrink-0 animate-spin motion-reduce:[animation-duration:2.5s]" aria-hidden="true" />
</template>
