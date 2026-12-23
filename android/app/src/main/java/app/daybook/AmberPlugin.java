package app.daybook;

import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import org.json.JSONArray;
import org.json.JSONObject;
import android.content.pm.PackageManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.ActivityCallback;
import androidx.activity.result.ActivityResult;
import org.json.JSONObject;

/** NIP-55 bridge to Amber (com.greenart7c3.nostrsigner) via activities. */
@CapacitorPlugin(name = "Amber")
public class AmberPlugin extends Plugin {
  private static final String AMBER = "com.greenart7c3.nostrsigner";

  @PluginMethod
  public void isAvailable(PluginCall call) {
    boolean ok = false;
    try {
      Intent probe = new Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:"));
      ok = !getContext().getPackageManager().queryIntentActivities(probe, 0).isEmpty();
    } catch (Exception ignored) {}
    JSObject r = new JSObject();
    r.put("available", ok);
    call.resolve(r);
  }

  private void launch(PluginCall call, Intent intent, String cb) {
    intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
    try {
      startActivityForResult(call, intent, cb);
    } catch (Exception e) {
      call.reject("Amber not reachable: " + e.getMessage());
    }
  }

  private void finish(PluginCall call, ActivityResult res, boolean isSign) {
    Intent data = res.getData();
    if (res.getResultCode() != android.app.Activity.RESULT_OK || data == null) {
      call.reject("Amber abgebrochen (code " + res.getResultCode() + ")");
      return;
    }
    if (data.getBooleanExtra("rejected", false)) { call.reject("vom Nutzer abgelehnt"); return; }
    String err = data.getStringExtra("error");
    if (err != null) { call.reject(err); return; }
    JSObject out = new JSObject();
    String result = data.getStringExtra("result");
    if (result != null && (result.startsWith("Could not") || result.startsWith("Not logged") || result.startsWith("Too many"))) { call.reject(result); return; }
    String event = data.getStringExtra("event");
    String pkg = data.getStringExtra("package");
    if (pkg != null) out.put("package", pkg);
    if (isSign) out.put("event", event != null ? event : result);
    else out.put("result", result != null ? result : "");
    call.resolve(out);
  }

  @ActivityCallback
  private void onPubkey(PluginCall call, ActivityResult res) { finish(call, res, false); }

  @ActivityCallback
  private void onSign(PluginCall call, ActivityResult res) { finish(call, res, true); }

  @ActivityCallback
  private void onEncrypt(PluginCall call, ActivityResult res) { finish(call, res, false); }

  @ActivityCallback
  private void onDecrypt(PluginCall call, ActivityResult res) { finish(call, res, false); }

  /** NIP-55 ContentResolver: background call for "remembered" permissions (no Activity, no popup). */
  private boolean tryContent(PluginCall call, String method, String payload, String pubkey, String user, boolean isSign) {
    try {
      Uri uri = Uri.parse("content://" + AMBER + "." + method);
      Cursor c = getContext().getContentResolver().query(uri, new String[]{payload, pubkey == null ? "" : pubkey, user == null ? "" : user}, null, null, null);
      if (c == null) return false;
      try {
        if (!c.moveToFirst()) return false;
        int rej = c.getColumnIndex("rejected");
        if (rej >= 0 && c.getInt(rej) != 0) { call.reject("vom Nutzer abgelehnt"); return true; }
        int ir = c.getColumnIndex("result");
        String result = ir >= 0 && !c.isNull(ir) ? c.getString(ir) : "";
        if (result.startsWith("Could not") || result.startsWith("Not logged") || result.startsWith("Too many")) { call.reject(result); return true; }
        JSObject out = new JSObject();
        if (isSign) {
          int ie = c.getColumnIndex("event");
          String ev = ie >= 0 && !c.isNull(ie) ? c.getString(ie) : null;
          if (ev == null && result != null && result.startsWith("{")) ev = result;
          if (ev == null) return false; // not signed -> fallthrough to intent
          out.put("event", ev);
        } else {
          if (result == null) return false;
          out.put("result", result);
        }
        call.resolve(out);
        return true;
      } finally { c.close(); }
    } catch (Exception e) {
      return false;
    }
  }

  private static String permsJson() {
    try {
      JSONArray a = new JSONArray();
      int[] kinds = {30300,30301,30302,30303,30304,30305,30306,30307,30310,30311,30312,30313};
      for (int k : kinds) { JSONObject o = new JSONObject(); o.put("type", "sign_event"); o.put("kind", k); a.put(o); }
      for (String t : new String[]{"nip44_encrypt","nip44_decrypt","get_public_key"}) { JSONObject o = new JSONObject(); o.put("type", t); a.put(o); }
      return a.toString();
    } catch (Exception e) { return "[]"; }
  }

  @PluginMethod
  public void getPublicKey(PluginCall call) {
    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:"));
    i.putExtra("type", "get_public_key");
    String perms = call.getString("permissions", null);
    i.putExtra("permissions", perms != null ? perms : permsJson());
    launch(call, i, "onPubkey");
  }

  @PluginMethod
  public void signEvent(PluginCall call) {
    try {
      JSONObject tpl = new JSONObject(call.getString("event", "{}"));
      if (!tpl.has("created_at")) tpl.put("created_at", System.currentTimeMillis() / 1000);
      String user0 = call.getString("currentUser", null);
      if (tryContent(call, "SIGN_EVENT", tpl.toString(), "", user0, true)) return;
      Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:" + tpl.toString()));
      i.setPackage(AMBER);
      i.putExtra("type", "sign_event");
      String user = call.getString("currentUser", null);
      if (user != null && !user.isEmpty()) i.putExtra("current_user", user);
      launch(call, i, "onSign");
    } catch (Exception e) {
      call.reject("bad event: " + e.getMessage());
    }
  }

  @PluginMethod
  public void nip44Encrypt(PluginCall call) {
    String plain = call.getString("plaintext", "");
    if (tryContent(call, "NIP44_ENCRYPT", plain, call.getString("pubkey", ""), call.getString("currentUser", null), false)) return;
    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:" + plain));
    i.setPackage(AMBER);
    i.putExtra("type", "nip44_encrypt");
    i.putExtra("pubkey", call.getString("pubkey", ""));
    String user = call.getString("currentUser", null);
    if (user != null && !user.isEmpty()) i.putExtra("current_user", user);
    launch(call, i, "onEncrypt");
  }

  @PluginMethod
  public void nip44Decrypt(PluginCall call) {
    String cipher = call.getString("ciphertext", "");
    if (tryContent(call, "NIP44_DECRYPT", cipher, call.getString("pubkey", ""), call.getString("currentUser", null), false)) return;
    Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("nostrsigner:" + cipher));
    i.setPackage(AMBER);
    i.putExtra("type", "nip44_decrypt");
    i.putExtra("pubkey", call.getString("pubkey", ""));
    String user = call.getString("currentUser", null);
    if (user != null && !user.isEmpty()) i.putExtra("current_user", user);
    launch(call, i, "onDecrypt");
  }

}
