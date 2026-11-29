'use client';

/* A link into the app from a PUBLIC page. Signed in, it goes straight there; signed out, it goes
   to sign-up first and comes back afterwards (?next=), instead of bouncing off the auth gate to a
   sign-in form for someone who has no account yet. */
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';

export default function JoinLink({ href, className, children }: {
  href: string; className?: string; children: React.ReactNode;
}) {
  const { user } = useAuth();
  return (
    <Link href={user ? href : `/auth/signup?next=${encodeURIComponent(href)}`} className={className}>
      {children}
    </Link>
  );
}
