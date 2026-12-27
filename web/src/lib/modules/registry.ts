export interface HisaablyModuleMeta {
  id: string;
  label: string;
  shortLabel: string;
  icon: 'activity' | 'receipt' | 'repeat' | 'trending-up' | 'landmark' | 'scan-line' | 'sliders';
  group: 'core' | 'wealth' | 'tools';
  mobilePin?: boolean;
  description: string;
}

/**
 * Central Module Registry.
 * Adding a new personal-hub module requires registering its metadata here
 * and mapping its Svelte component in Shell.svelte — core auth, E2EE vault,
 * and sync require zero changes.
 */
export const MODULE_REGISTRY: HisaablyModuleMeta[] = [
  {
    id: 'overview',
    label: 'Overview',
    shortLabel: 'Home',
    icon: 'activity',
    group: 'core',
    mobilePin: true,
    description: 'Rolling spend, YTD pulse, and bucket snapshot',
  },
  {
    id: 'expenses',
    label: 'Expenses',
    shortLabel: 'Spend',
    icon: 'receipt',
    group: 'core',
    mobilePin: true,
    description: 'Ledger, Food, Beverages, and custom buckets',
  },
  {
    id: 'ingest',
    label: 'Import',
    shortLabel: 'Import',
    icon: 'scan-line',
    group: 'core',
    mobilePin: true,
    description: 'Bank, credit card & brokerage CSVs, PDFs, and payment screenshots',
  },
  {
    id: 'subscriptions',
    label: 'Subscriptions',
    shortLabel: 'Subs',
    icon: 'repeat',
    group: 'core',
    description: 'Recurring charges and monthly burn',
  },
  {
    id: 'investments',
    label: 'Investments',
    shortLabel: 'Invest',
    icon: 'trending-up',
    group: 'wealth',
    mobilePin: true,
    description: 'Holdings, P&L, and auto-parsed investment PDFs',
  },
  {
    id: 'net-worth',
    label: 'Net Worth',
    shortLabel: 'Wealth',
    icon: 'landmark',
    group: 'wealth',
    mobilePin: true,
    description: 'Assets, liabilities, and wealth trajectory',
  },
  {
    id: 'settings',
    label: 'Settings',
    shortLabel: 'More',
    icon: 'sliders',
    group: 'tools',
    description: 'Currencies, cycle, OpenAI key, invites & encrypted repo',
  },
];
