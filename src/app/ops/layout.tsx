"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/components/auth-provider";
import { getSupabaseClient } from "@/lib/supabase";
import OpsPasswordSetup from "@/components/ops/OpsPasswordSetup";

interface OpsSessionState {
  checked: boolean;
  isStaff: boolean;
  role: string;
  email: string;
}

const OpsFallback = () => (
  <div className="flex min-h-[100svh] items-center justify-center bg-[#121614] text-white/70">
    <p className="font-body text-[12px] uppercase tracking-[0.2em]">
      Loading Creston Operations…
    </p>
  </div>
);

function OpsLayoutInner({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useAuth();
  const pathname = usePathname();
  const [sessionState, setSessionState] = useState<OpsSessionState>({
    checked: false,
    isStaff: false,
    role: "client",
    email: "",
  });
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  // Kept open across the sign-in that verifying the emailed code performs, so
  // the password step is not replaced by the console mid-way.
  const [passwordSetupOpen, setPasswordSetupOpen] = useState(false);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      setSessionState({ checked: true, isStaff: false, role: "client", email: "" });
      return;
    }

    let active = true;
    void (async () => {
      try {
        const { data } = await getSupabaseClient().auth.getSession();
        const token = data.session?.access_token;
        if (!token) {
          if (active) setSessionState({ checked: true, isStaff: false, role: "client", email: user.email ?? "" });
          return;
        }
        const res = await fetch("/api/ops/session", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!res.ok) {
          if (active) setSessionState({ checked: true, isStaff: false, role: "client", email: user.email ?? "" });
          return;
        }
        const body = (await res.json()) as { isStaff?: boolean; role?: string; email?: string };
        if (active) {
          setSessionState({
            checked: true,
            isStaff: body.isStaff === true,
            role: body.role ?? "client",
            email: body.email ?? user.email ?? "",
          });
        }
      } catch {
        if (active) setSessionState({ checked: true, isStaff: false, role: "client", email: user.email ?? "" });
      }
    })();

    return () => {
      active = false;
    };
  }, [user, loading]);

  const handleStaffSignIn = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loginBusy) return;
    setLoginBusy(true);
    setLoginError(null);
    try {
      const { error } = await getSupabaseClient().auth.signInWithPassword({
        email: loginEmail.trim(),
        password: loginPassword,
      });
      if (error) {
        setLoginError(error.message);
      }
    } catch (caught) {
      setLoginError(caught instanceof Error ? caught.message : "Sign-in failed.");
    } finally {
      setLoginBusy(false);
    }
  };

  if (loading || !sessionState.checked) {
    return (
      <div className="flex min-h-[100svh] items-center justify-center bg-[#121614] text-white/70">
        <p className="font-body text-[12px] uppercase tracking-[0.2em]">
          Verifying Creston Operations session…
        </p>
      </div>
    );
  }

  if (passwordSetupOpen) {
    return (
      <div className="flex min-h-[100svh] items-center justify-center bg-[#121614] px-4">
        <div className="w-full max-w-[420px] rounded-[18px] border border-white/10 bg-[#1a201d] p-7 text-white shadow-2xl">
          <p className="font-body text-[10px] uppercase tracking-[0.22em] text-[#7cc4a3]">
            Crestion Labs · Internal
          </p>
          <h1 className="mt-2 font-accent text-[32px] leading-none text-white">
            Set your password
          </h1>
          <OpsPasswordSetup
            initialEmail={loginEmail}
            onFinished={() => setPasswordSetupOpen(false)}
            onCancel={() => setPasswordSetupOpen(false)}
          />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-[100svh] items-center justify-center bg-[#121614] px-4">
        <div className="w-full max-w-[420px] rounded-[18px] border border-white/10 bg-[#1a201d] p-7 text-white shadow-2xl">
          <p className="font-body text-[10px] uppercase tracking-[0.22em] text-[#7cc4a3]">
            Crestion Labs · Internal
          </p>
          <h1 className="mt-2 font-accent text-[32px] leading-none text-white">
            Operations Console
          </h1>
          <p className="mt-2 font-body text-[12px] leading-5 text-white/65">
            Sign in with a founder or staff account to review submissions, approve worker runs, and publish 3D worlds.
          </p>

          <form onSubmit={handleStaffSignIn} className="mt-6 space-y-4">
            <div>
              <label htmlFor="ops-email" className="block font-body text-[10px] uppercase tracking-[0.14em] text-white/60">
                Staff Email
              </label>
              <input
                id="ops-email"
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="crestionlabs@gmail.com"
                className="mt-1.5 h-10 w-full rounded-[8px] border border-white/15 bg-black/30 px-3 font-body text-[13px] text-white outline-none focus:border-[#2a7857]"
              />
            </div>
            <div>
              <label htmlFor="ops-password" className="block font-body text-[10px] uppercase tracking-[0.14em] text-white/60">
                Password
              </label>
              <input
                id="ops-password"
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                className="mt-1.5 h-10 w-full rounded-[8px] border border-white/15 bg-black/30 px-3 font-body text-[13px] text-white outline-none focus:border-[#2a7857]"
              />
            </div>
            {loginError && (
              <p role="alert" className="rounded-[8px] border border-red-400/30 bg-red-950/60 px-3 py-2 font-body text-[11.5px] text-red-200">
                {loginError}
              </p>
            )}
            <button
              type="submit"
              disabled={loginBusy}
              className="w-full rounded-[9px] bg-[#1f5e44] py-2.5 font-body text-[11px] font-semibold uppercase tracking-[0.14em] text-white transition-colors hover:bg-[#2a7857] disabled:opacity-60"
            >
              {loginBusy ? "Signing in…" : "Sign in to /ops"}
            </button>
          </form>

          <button
            type="button"
            onClick={() => {
              setLoginError(null);
              setPasswordSetupOpen(true);
            }}
            className="mt-4 w-full font-body text-[11.5px] text-[#8de0b9] hover:text-white"
          >
            Forgot your password, or never set one?
          </button>

          <div className="mt-5 border-t border-white/10 pt-4 text-center">
            <Link href="/" className="font-body text-[11px] text-white/55 hover:text-white">
              Return to Creston Labs
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!sessionState.isStaff) {
    return (
      <div className="flex min-h-[100svh] items-center justify-center bg-[#121614] px-4">
        <div className="w-full max-w-[460px] rounded-[18px] border border-red-500/20 bg-[#1a201d] p-7 text-white shadow-2xl">
          <p className="font-body text-[10px] uppercase tracking-[0.22em] text-red-300">
            403 · Access Restricted
          </p>
          <h1 className="mt-2 font-accent text-[30px] leading-none text-white">
            Founder or staff role required.
          </h1>
          <p className="mt-3 font-body text-[12.5px] leading-6 text-white/70">
            You are signed in as <span className="text-white">{sessionState.email || user.email}</span>{" "}
            (role: <span className="text-white">{sessionState.role}</span>). Internal operations controls are unavailable to client accounts.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link
              href="/dashboard"
              className="rounded-[8px] bg-[#1f5e44] px-4 py-2 font-body text-[11px] font-medium text-white hover:bg-[#2a7857]"
            >
              Go to Client Portal
            </Link>
            <button
              type="button"
              onClick={() => void logout()}
              className="rounded-[8px] border border-white/15 px-4 py-2 font-body text-[11px] text-white/80 hover:bg-white/5"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100svh] bg-[#f4f5f4] text-[#171713]">
      <header className="sticky top-0 z-40 border-b border-black/[0.08] bg-[#121614] text-white">
        <div className="mx-auto flex h-14 max-w-[1380px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-6">
            <Link href="/ops" className="flex items-center gap-2.5">
              <span className="font-body text-[15px] font-bold tracking-[-0.02em] text-white">
                CrestionLabs
              </span>
              <span className="rounded-full border border-[#2a7857] bg-[#1f5e44]/40 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-[#8de0b9]">
                Ops
              </span>
            </Link>
            <nav className="flex items-center gap-4 font-body text-[12px]">
              <Link
                href="/ops"
                className={pathname === "/ops" ? "text-white font-medium" : "text-white/60 hover:text-white"}
              >
                Queue
              </Link>
              <Link href="/dashboard" className="text-white/60 hover:text-white">
                Client Portal
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden font-mono text-[11px] text-white/65 sm:inline">
              {sessionState.email} ({sessionState.role})
            </span>
            <button
              type="button"
              onClick={() => void logout()}
              className="rounded-[7px] border border-white/15 px-3 py-1 font-body text-[11px] text-white/80 hover:bg-white/10"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1380px] px-4 py-7 sm:px-6 lg:px-8">{children}</main>
    </div>
  );
}

export default function OpsLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<OpsFallback />}>
      <OpsLayoutInner>{children}</OpsLayoutInner>
    </Suspense>
  );
}
