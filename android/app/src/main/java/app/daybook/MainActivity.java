package app.daybook;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
  @Override
  public void onCreate(Bundle savedInstanceState) {
    registerPlugin(AmberPlugin.class);
    super.onCreate(savedInstanceState);
  }
}
