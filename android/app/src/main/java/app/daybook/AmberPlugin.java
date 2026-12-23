package app.daybook;

import android.content.Intent;
import android.content.pm.PackageManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

/** NIP-55 bridge to Amber (com.greenart7c3.nostrsigner) via activities. */
@CapacitorPlugin(name = "Amber")
public class AmberPlugin extends Plugin {
  private static final String AMBER = "com.greenart7c3.nostrsigner";

  @PluginMethod
  public void isAvailable(PluginCall call) {
    boolean ok = false;
    try { getContext().getPackageManager().getPackageInfo(AMBER, 0); ok = true; } catch (PackageManager.NameNotFoundException ignored) {}
    JSObject r = new JSObject();
    r.put("available", ok);
    call.resolve(r);
  }

  private void launch(PluginCall call, Intent intent, int req) {
    intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
    try {
      startActivityForResult(call, intent, req);
    } catch (Exception e) {
      call.reject("Amber not reachable: " + e.getMessage());
    }
  }

  @PluginMethod
  public void getPublicKey(PluginCall call) {
    Intent i = new Intent(AMBER + ".GET_PUBLIC_KEY");
    i.setPackage(AMBER);
    String perms = call.getString("permissions", "sign_event:30300,sign_event:30301,sign_event:30302,sign_event:30303,sign_event:30304,sign_event:30305,sign_event:30306,sign_event:30307,sign_event:30310,sign_event:30311,sign_event:30312,sign_event:30313,nip44_encrypt,nip44_decrypt,get_public_key");
    i.putExtra("permissions", perms);
    i.putExtra("returnType", "pubkey");
    launch(call, i, 101);
  }

  @PluginMethod
  public void signEvent(PluginCall call) {
    try {
      Intent i = new Intent(AMBER + ".SIGN_EVENT");
      i.setPackage(AMBER);
      JSONObject tpl = new JSONObject(call.getString("event", "{}"));
      if (!tpl.has("created_at")) tpl.put("created_at", System.currentTimeMillis() / 1000);
      i.putExtra("event", tpl.toString());
      String user = call.getString("currentUser", null);
      if (user != null) i.putExtra("current_user", user);
      i.putExtra("returnType", "event");
      i.putExtra("type", "sign_event");
      launch(call, i, 102);
    } catch (Exception e) {
      call.reject("bad event: " + e.getMessage());
    }
  }

  @PluginMethod
  public void nip44Encrypt(PluginCall call) {
    Intent i = new Intent(AMBER + ".NIP44_ENCRYPT");
    i.setPackage(AMBER);
    i.putExtra("plaintext", call.getString("plaintext", ""));
    i.putExtra("pubkey", call.getString("pubkey", ""));
    String user = call.getString("currentUser", null);
    if (user != null) i.putExtra("current_user", user);
    i.putExtra("returnType", "content");
    i.putExtra("type", "nip44_encrypt");
    launch(call, i, 103);
  }

  @PluginMethod
  public void nip44Decrypt(PluginCall call) {
    Intent i = new Intent(AMBER + ".NIP44_DECRYPT");
    i.setPackage(AMBER);
    i.putExtra("ciphertext", call.getString("ciphertext", ""));
    String user = call.getString("currentUser", null);
    if (user != null) i.putExtra("current_user", user);
    i.putExtra("returnType", "content");
    i.putExtra("type", "nip44_decrypt");
    launch(call, i, 104);
  }

  @Override
  protected void handleOnActivityResult(int requestCode, int resultCode, Intent data) {
    super.handleOnActivityResult(requestCode, resultCode, data);
    PluginCall call = getSavedCall();
    if (call == null) return;
    if (data == null) { call.reject("Amber cancelled"); saveCall(null); return; }
    String err = data.getStringExtra("error");
    if (err != null) { call.reject(err); saveCall(null); return; }
    String result = data.getStringExtra("result");
    String event = data.getStringExtra("event");
    String pkg = data.getStringExtra("package");
    JSObject out = new JSObject();
    if (pkg != null) out.put("package", pkg);
    if (requestCode == 102) out.put("event", event != null ? event : result);
    else out.put("result", result != null ? result : "");
    call.resolve(out);
    saveCall(null);
  }
}
