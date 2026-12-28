"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { signInWithEmailAndPassword } from "firebase/auth";
import { broadcastSessionChange, SESSION_INVALIDATED } from "@/components/nav/session";
import { useEntryMode } from "@/components/auth/useEntryMode";
import { auth } from "@/lib/firebase/client";
import { safeNextPath } from "@/lib/auth/safe_next";
import { EntryShell } from "@/components/journey1/EntryShell";
import { PasswordField } from "@/components/journey1/PasswordField";
import styles from "@/components/journey1/EntryShell.module.css";

type Tab = "username" | "email";

const REJECTED = "Check your sign-in details and try again.";
const THROTTLED = "Too many attempts. Please wait and try again.";
const UNAVAILABLE = "We couldn’t reach the sign-in service. Check your connection and try again.";
const INCOMPLETE = "We couldn’t confirm your session. Please try signing in again.";

function signInError(error: unknown) {
  switch ((error as { code?: string } | null)?.code) {
    case "auth/too-many-requests":
      return THROTTLED;
    case "auth/invalid-email":
    case "auth/user-disabled":
    case "auth/invalid-login-credentials":
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return REJECTED;
    default:
      return UNAVAILABLE;
  }
}

export default function LoginPage() {
  const router = useRouter();
  const initialMode = useEntryMode();
  const [choice, setTab] = useState<Tab | null>(null);
  const tab = choice ?? initialMode;
  const pending = useRef(false);
  const helpQuery = tab === "email" ? "?mode=email" : "";
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    window.dispatchEvent(new Event(SESSION_INVALIDATED));
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (pending.current) return;
    if (!identifier.trim() || !password) {
      setError("Enter your sign-in details to continue.");
      return;
    }
    pending.current = true;
    let authenticated = false;
    let accepted = false;
    setError(null);
    setSubmitting(true);
    try {
      // Resolve username → email if necessary.
      let email: string;
      if (tab === "email") {
        email = identifier.trim();
      } else {
        const res = await fetch("/api/auth/resolve-username", {
          method: "POST",
          signal: AbortSignal.timeout(20000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: identifier.trim() }),
        });
        if (!res.ok) {
          // Never distinguish an unknown identifier from a rejected password.
          setError(res.status === 429 ? THROTTLED
            : [400, 401, 403, 404].includes(res.status) ? REJECTED : UNAVAILABLE);
          return;
        }
        const body = (await res.json()) as { email?: string };
        if (typeof body?.email !== "string" || !body.email.trim()) {
          setError(UNAVAILABLE);
          return;
        }
        email = body.email;
      }

      // Sign in with Firebase to obtain an ID token.
      const credential = await signInWithEmailAndPassword(
        auth,
        email,
        password,
      );
      authenticated = true;
      const idToken = await credential.user.getIdToken();

      // Exchange the ID token for a session cookie. The session route also
      // checks the profile's status and refuses inactive accounts.
      const sessionRes = await fetch("/api/auth/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({ idToken }),
      });
      if (!sessionRes.ok) {
        const body = await sessionRes.json().catch(() => ({}));
        // The refusal marker is the envelope's `error.detail`; a bare string
        // `error` is accepted too.
        const marker =
          typeof body?.error === "string" ? body.error : body?.error?.detail;
        if (marker === "account_pending") {
          setError("Your account is waiting for approval.");
        } else if (marker === "email_not_verified") {
          setError("Please verify your email address first.");
        } else if (marker === "account_inactive") {
          setError(
            "Your account is not active. Please contact the administrator.",
          );
        } else {
          setError(sessionRes.status === 429 ? THROTTLED : INCOMPLETE);
        }
        return;
      }

      const session = (await sessionRes.json()) as {
        ok?: boolean;
        username_setup_required?: boolean;
      };
      if (session?.ok !== true) {
        setError(INCOMPLETE);
        return;
      }
      setPassword("");
      window.dispatchEvent(new Event("madhav:directory-home"));
      broadcastSessionChange();
      const params = new URLSearchParams(window.location.search);
      const requestedSetup = params.get("setup") === "1";
      // SS N-379: `next` is untrusted input (any link can carry it). It is only
      // ever used through safeNextPath (same-origin /share/ or /clients/ paths);
      // anything else falls back to the default page.
      const safeNext = safeNextPath(params.get("next"));
      router.push(
        session.username_setup_required || requestedSetup
          ? (safeNext ? `/setup-account?next=${encodeURIComponent(safeNext)}` : "/setup-account")
          : (safeNext ?? "/dashboard"),
      );
      router.refresh();
      accepted = true;
    } catch (err) {
      setError(authenticated ? INCOMPLETE : signInError(err));
    } finally {
      if (!accepted) {
        // A lost session response is not proof of either success or rejection.
        if (authenticated) {
          try { await auth.signOut(); } catch { setError(INCOMPLETE); }
        }
        pending.current = false;
        setSubmitting(false);
      }
    }
  }

  return (
    <EntryShell name="login">
      <form
        onSubmit={handleSubmit}
        className={`j1-form j1-sign-in-form ${styles.signInForm}`}
        aria-label="Sign in"
        aria-busy={submitting}
      >
        <div className="j1-tabs" role="group" aria-label="Sign in with">
          {(["username", "email"] as const).map((key) => (
            <button
              key={key}
              type="button"
              disabled={submitting}
              aria-pressed={tab === key}
              onClick={() => {
                if (key === tab) return;
                setPassword("");
                setTab(key);
                const url = new URL(window.location.href);
                if (key === "email") url.searchParams.set("mode", "email");
                else url.searchParams.delete("mode");
                window.history.replaceState(null, "", url.pathname + url.search + url.hash);
                setIdentifier("");
                setError(null);
              }}
            >
              {key === "username" ? "Username" : "Email"}
            </button>
          ))}
        </div>
        <label className="j1-field">
          <span>{tab === "username" ? "Username" : "Email"}</span>
          <input
            required
            type={tab === "email" ? "email" : "text"}
            autoComplete={tab === "email" ? "email" : "username"}
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={254}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            disabled={submitting}
          />
        </label>
        <PasswordField
          key={tab}
          label="Password"
          value={password}
          onChange={setPassword}
          disabled={submitting}
        />
        {error && (
          <p role="alert" className="j1-error">
            {error}
          </p>
        )}
        <button type="submit" className="j1-btn" disabled={submitting}>
          {submitting ? "Signing in…" : "Sign in"}
        </button>
        <div className={styles.help}>
          <Link href={"/login/recovery" + helpQuery}>Forgotten password</Link>
          <Link href={"/login/request-access" + helpQuery}>Request access</Link>
        </div>
      </form>
    </EntryShell>
  );
}
