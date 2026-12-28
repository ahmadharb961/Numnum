package me.numnum.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // numnum's own plugins, before the bridge starts
        registerPlugin(ReelPlayerPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
