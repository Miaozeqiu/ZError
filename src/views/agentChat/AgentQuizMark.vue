<template>
  <span class="quiz-entry-icon" aria-hidden="true">
    <svg viewBox="0 0 24 24" width="63%" height="63%" fill="currentColor">
      <rect x="3" y="3" width="15" height="18" rx="3" transform="rotate(-10 10.5 12)" opacity=".35" />
      <path fill-rule="evenodd" d="M9 2h9a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3Zm1 5a1 1 0 0 0 0 2h7a1 1 0 0 0 0-2Zm0 4a1 1 0 0 0 0 2h7a1 1 0 0 0 0-2Zm0 4a1 1 0 0 0 0 2h4a1 1 0 0 0 0-2Z" />
    </svg>
  </span>
</template>

<style scoped>
.quiz-entry-icon {
  display: grid;
  place-items: center;
  width: var(--quiz-icon-size, 38px);
  height: var(--quiz-icon-size, 38px);
  border-radius: 28%;
  color: #e99a18;
  background: color-mix(in srgb, #ffb523 15%, var(--bg-secondary));
}
</style>
