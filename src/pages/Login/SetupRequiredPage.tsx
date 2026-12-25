import { Terminal } from 'lucide-react';
import { AuthShell } from './AuthShell';

export function SetupRequiredPage() {
  return (
    <AuthShell
      title="Environment Setup Required"
      subtitle="Connect your Firebase project and Cloudflare Worker API before signing in."
    >
      <div className="space-y-4 text-xs text-zinc-300 leading-relaxed">
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/25 bg-amber-500/10 p-3.5 text-amber-200">
          <Terminal className="h-5 w-5 shrink-0 mt-0.5" />
          <p>
            No valid Firebase configuration was found in your Vite environment variables. WITHOUT never uses fake auth or hardcoded credentials.
          </p>
        </div>

        <ol className="list-decimal space-y-2 pl-5 text-zinc-400">
          <li>Copy <code className="rounded bg-white/10 px-1.5 py-0.5 text-zinc-200">.env.example</code> to <code className="rounded bg-white/10 px-1.5 py-0.5 text-zinc-200">.env</code>.</li>
          <li>Add your Firebase Web App credentials (<code className="text-zinc-200">VITE_FIREBASE_*</code>).</li>
          <li>Deploy the Cloudflare Worker in <code className="text-zinc-200">functions/worker</code> and set <code className="text-zinc-200">VITE_API_BASE_URL</code>.</li>
          <li>Restart the Vite dev server or rebuild the app.</li>
        </ol>
      </div>
    </AuthShell>
  );
}
