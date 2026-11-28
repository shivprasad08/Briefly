import type { Metadata } from 'next';
import { Styleguide } from './styleguide';

// Internal reference. Not linked anywhere and not indexed.
export const metadata: Metadata = {
  title: 'Styleguide · Briefly',
  robots: { index: false, follow: false, nocache: true },
};

export default function StyleguidePage() {
  return <Styleguide />;
}
