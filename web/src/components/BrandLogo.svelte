<script lang="ts">
  let {
    variant = 'primary',
    tone = 'auto',
    heightClass,
    class: className = '',
  }: {
    variant?: 'primary' | 'mark';
    tone?: 'auto' | 'on-dark' | 'on-light';
    heightClass?: string;
    class?: string;
  } = $props();

  const sizeClass = $derived(
    heightClass ?? (variant === 'mark' ? 'h-12' : 'h-8'),
  );
</script>

{#if variant === 'mark'}
  <img
    src="/logo/hisaably-mark-color.svg"
    alt="Hisaably"
    class="{sizeClass} w-auto select-none shrink-0 {className}"
    draggable="false"
    decoding="async"
  />
{:else if tone === 'on-dark'}
  <img
    src="/logo/hisaably-primary-on-dark.svg"
    alt="Hisaably"
    class="{sizeClass} w-auto select-none shrink-0 {className}"
    draggable="false"
    decoding="async"
  />
{:else if tone === 'on-light'}
  <img
    src="/logo/hisaably-primary-on-light.svg"
    alt="Hisaably"
    class="{sizeClass} w-auto select-none shrink-0 {className}"
    draggable="false"
    decoding="async"
  />
{:else}
  <img
    src="/logo/hisaably-primary-on-light.svg"
    alt="Hisaably"
    class="brand-logo-light {sizeClass} w-auto select-none shrink-0 {className}"
    draggable="false"
    decoding="async"
  />
  <img
    src="/logo/hisaably-primary-on-dark.svg"
    alt="Hisaably"
    class="brand-logo-dark {sizeClass} w-auto select-none shrink-0 {className}"
    draggable="false"
    decoding="async"
  />
{/if}

<style>
  .brand-logo-dark {
    display: none;
  }

  .brand-logo-light {
    display: block;
  }

  :global(.dark) .brand-logo-light {
    display: none;
  }

  :global(.dark) .brand-logo-dark {
    display: block;
  }

  @media (prefers-color-scheme: dark) {
    :global(:root:not(.light)) .brand-logo-light {
      display: none;
    }

    :global(:root:not(.light)) .brand-logo-dark {
      display: block;
    }
  }
</style>
