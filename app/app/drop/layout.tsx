import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Active Drops | Circuit',
};

export default function DropLayout({ children }: { children: React.ReactNode }) {
  return children;
}
