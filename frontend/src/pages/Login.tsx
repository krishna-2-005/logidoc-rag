import { FileSearch, LogIn, MailCheck, Scale, ShieldCheck } from "lucide-react"
import { useState, type FormEvent } from "react"
import { Alert } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input, Label } from "@/components/ui/input"
import { useLogin } from "@/hooks/queries"
import { errorMessage } from "@/components/common/states"

const POINTS = [
  { icon: FileSearch, title: "Every finding shows its document", text: "Bills of lading, proofs of delivery and invoices are compared, with the page behind each result." },
  { icon: Scale, title: "Invoices checked against the contract", text: "Each charge is audited against the rate confirmation, in code, not by a language model." },
  { icon: MailCheck, title: "An agent prepares, a person decides", text: "The carrier message is drafted with the amounts cited. Nothing is sent without your approval." },
]

function Mark({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={className}>
      <svg viewBox="0 0 24 24" className="size-[55%]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
        <path d="M3 8.5 12 4l9 4.5v7L12 20l-9-4.5z" />
        <path d="M3 8.5 12 13l9-4.5M12 13v7" />
      </svg>
    </span>
  )
}

export function Login() {
  const login = useLogin()
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!username.trim() || !password) return
    login.mutate({ username: username.trim(), password })
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      {/* What the product is, for the person about to sign in */}
      <section aria-label="About LogiDoc" className="brand-surface relative hidden overflow-hidden px-14 py-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="flex items-center gap-3">
          <Mark className="grid size-10 place-items-center rounded-xl bg-gradient-to-br from-[hsl(222_96%_62%)] to-[hsl(250_84%_58%)] text-white shadow-[0_8px_20px_-6px_hsl(231_90%_55%/0.9)] ring-1 ring-white/20" />
          <div>
            <p className="text-[16px] font-semibold leading-none tracking-tight">LogiDoc</p>
            <p className="mt-1.5 text-[11px] leading-none text-navy-text/70">Freight audit intelligence</p>
          </div>
        </div>

        <div className="max-w-lg">
          <p className="text-[34px] font-semibold leading-[1.15] tracking-[-0.025em]">
            Freight paperwork, audited and <span className="bg-gradient-to-r from-[hsl(214_100%_78%)] to-[hsl(190_95%_70%)] bg-clip-text text-transparent">ready to act on</span>.
          </p>
          <ul className="mt-10 space-y-6">
            {POINTS.map(({ icon: Icon, title, text }) => (
              <li key={title} className="flex gap-4">
                <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl border border-white/10 bg-white/[0.07] text-[hsl(214_100%_82%)]">
                  <Icon className="size-[18px]" />
                </span>
                <div>
                  <p className="text-[15px] font-semibold">{title}</p>
                  <p className="mt-1 text-[13.5px] leading-relaxed text-navy-text/75">{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <p className="flex items-center gap-2 text-xs text-navy-text/60">
          <ShieldCheck className="size-4" aria-hidden="true" /> Runs on this installation, with local language models.
        </p>
      </section>

      <main className="grid place-items-center px-5 py-10">
        <div className="w-full max-w-[25rem]">
          <Mark className="mb-8 grid size-11 place-items-center rounded-xl bg-gradient-to-br from-[hsl(222_96%_62%)] to-[hsl(250_84%_58%)] text-white shadow-raised lg:hidden" />

          <div className="rounded-xl border border-border/80 bg-card p-8 shadow-raised">
            <h1 className="text-[24px] font-semibold tracking-[-0.02em]">Sign in to LogiDoc</h1>
            <p className="mt-1.5 text-sm text-muted-foreground">Freight audit intelligence for your shipment documents.</p>

            <form onSubmit={submit} className="mt-7 space-y-4" noValidate>
              <div className="space-y-1.5">
                <Label htmlFor="username">User name</Label>
                <Input id="username" name="username" className="h-10" autoComplete="username" autoFocus value={username} onChange={(event) => setUsername(event.target.value)} aria-required="true" />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="password">Password</Label>
                <Input id="password" name="password" type="password" className="h-10" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} aria-required="true" />
              </div>

              {login.isError && <Alert tone="bad">{errorMessage(login.error)}</Alert>}

              <Button type="submit" size="lg" className="w-full" disabled={login.isPending || !username.trim() || !password}>
                <LogIn /> {login.isPending ? "Signing in…" : "Sign in"}
              </Button>
            </form>
          </div>

          <p className="mt-5 px-1 text-xs leading-relaxed text-muted-foreground">Accounts are created by the administrator of this installation. Use a secure (HTTPS) connection.</p>
        </div>
      </main>
    </div>
  )
}
