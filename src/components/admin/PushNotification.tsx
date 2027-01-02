import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { BellRing, Send, FlaskConical, Loader2, Smartphone } from "lucide-react";
import { format } from "date-fns";

interface HistoryRow {
  id: string;
  title: string;
  message: string;
  mode: "test" | "all";
  success_count: number;
  failure_count: number;
  created_at: string;
}

interface SendResult {
  success_count: number;
  failure_count: number;
  device_count: number;
  mode: "test" | "all";
}

async function invokePush(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("send-push-notification", { body });
  if (error) {
    // Edge function returns JSON { error } — surface its real message.
    let message = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      const parsed = ctx ? await ctx.clone().json() : null;
      if (parsed?.error) message = parsed.error;
    } catch { /* keep default */ }
    throw new Error(message);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

/**
 * Notification Dir — Firebase push to phones.
 * Separate from "Farriin Dir" (in-app messages); that page is untouched.
 */
export function PushNotification() {
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [confirmAll, setConfirmAll] = useState(false);
  const [lastResult, setLastResult] = useState<SendResult | null>(null);
  const queryClient = useQueryClient();

  const { data: status, isLoading, error: statusError } = useQuery({
    queryKey: ["push-notification-status"],
    queryFn: async () => invokePush({ action: "status" }) as Promise<{ device_count: number; history: HistoryRow[] }>,
  });

  const sendMutation = useMutation({
    mutationFn: async (mode: "test" | "all") =>
      invokePush({ mode, title: title.trim(), message: message.trim() }) as Promise<SendResult>,
    onSuccess: (result) => {
      setLastResult(result);
      if (result.failure_count === 0 && result.success_count > 0) {
        toast.success(`Notification-ku wuxuu gaadhay ${result.success_count} device`);
      } else {
        toast.error(`Gaadhay: ${result.success_count} · Khalad: ${result.failure_count}`);
      }
      queryClient.invalidateQueries({ queryKey: ["push-notification-status"] });
    },
    onError: (error: Error) => {
      setLastResult(null);
      toast.error("Khalad: " + error.message);
      queryClient.invalidateQueries({ queryKey: ["push-notification-status"] });
    },
  });

  const validate = () => {
    if (!title.trim() || !message.trim()) {
      toast.error("Fadlan buuxi Cinwaan iyo Fariin");
      return false;
    }
    return true;
  };

  const deviceCount = status?.device_count ?? 0;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <BellRing className="h-5 w-5 text-green-700" />
            Notification-ka telefoonka dir
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-2 rounded-lg bg-green-50 dark:bg-green-950 px-4 py-3 text-green-800 dark:text-green-200">
            <Smartphone className="h-5 w-5 shrink-0" />
            {isLoading ? (
              <span className="text-sm">Devices waa la hubinayaa…</span>
            ) : statusError ? (
              <span className="text-sm">Devices lama helin: {(statusError as Error).message}</span>
            ) : (
              <span className="text-sm font-medium">Devices diiwaan gashan: {deviceCount}</span>
            )}
          </div>

          <div>
            <label className="text-sm font-medium mb-1 block">Cinwaan</label>
            <Input
              placeholder="Tusaale: Al-Islaam Data"
              value={title}
              maxLength={120}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div>
            <label className="text-sm font-medium mb-1 block">Fariin</label>
            <Textarea
              placeholder="Qoraalka notification-ka..."
              value={message}
              maxLength={1000}
              onChange={(e) => setMessage(e.target.value)}
              rows={4}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Button
              variant="outline"
              className="border-green-700 text-green-700 hover:bg-green-50"
              disabled={sendMutation.isPending}
              onClick={() => validate() && sendMutation.mutate("test")}
            >
              {sendMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <FlaskConical className="h-4 w-4 mr-2" />
              )}
              Tijaabo dir
            </Button>
            <Button
              className="bg-green-700 hover:bg-green-800 text-white"
              disabled={sendMutation.isPending}
              onClick={() => validate() && setConfirmAll(true)}
            >
              <Send className="h-4 w-4 mr-2" />
              Dhammaan u dir
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Tijaabo = device-ka ugu dambeeyay ee app-ka furay oo keliya. Dhammaan = {deviceCount} device oo diiwaan gashan.
          </p>

          {lastResult && (
            <div className={`rounded-lg px-4 py-3 text-sm font-medium ${
              lastResult.failure_count === 0
                ? "bg-green-50 text-green-800 dark:bg-green-950 dark:text-green-200"
                : "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-200"
            }`}>
              {lastResult.mode === "test" ? "Tijaabo" : "Dhammaan"} — Gaadhay: {lastResult.success_count} device · Khalad: {lastResult.failure_count}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Taariikhda la diray</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : status?.history && status.history.length > 0 ? (
            <div className="space-y-3">
              {status.history.map((row) => (
                <div key={row.id} className="rounded-lg border p-3">
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-semibold text-sm break-words min-w-0">{row.title}</p>
                    <span className="shrink-0 rounded-full bg-green-100 text-green-800 text-xs px-2 py-0.5">
                      {row.mode === "test" ? "Tijaabo" : "Dhammaan"}
                    </span>
                  </div>
                  <p className="text-sm text-muted-foreground mt-1 whitespace-pre-wrap break-words">{row.message}</p>
                  <p className="text-xs text-muted-foreground mt-2">
                    Gaadhay: {row.success_count} device · Khalad: {row.failure_count} ·{" "}
                    {format(new Date(row.created_at), "MMM dd, yyyy HH:mm")}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-center text-muted-foreground py-8">Weli notification lama dirin</p>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={confirmAll} onOpenChange={setConfirmAll}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Dhammaan ma u dirtaa?</AlertDialogTitle>
            <AlertDialogDescription>
              Notification-kan wuxuu u tegayaa {deviceCount} device oo diiwaan gashan.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Maya</AlertDialogCancel>
            <AlertDialogAction
              className="bg-green-700 hover:bg-green-800"
              onClick={() => sendMutation.mutate("all")}
            >
              Haa, dir
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
