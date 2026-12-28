import Capacitor
import UIKit

/// The app's screen: Capacitor's web view, plus numnum's own plugins.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(ReelPlayerPlugin())
    }
}
