import { NextResponse } from "next/server";

// Tells Android phones that numnum.me's shared links open in the numnum app. The fingerprints are
// Google Play's app-signing key (the one installs are signed with) and the earlier/upload keys.
const FINGERPRINTS = [
  "E0:F9:36:15:39:77:60:F9:D9:74:96:F8:55:20:9A:87:69:82:D0:25:5D:20:CC:88:3E:FE:89:0F:25:C1:D6:78",
  "67:CD:F8:45:A1:00:BB:0F:96:8B:71:7F:E1:0F:39:B4:A2:A1:6F:A0:7E:46:76:CF:14:F5:39:D3:9A:F8:BF:74",
  "52:DC:43:84:1A:9D:30:71:67:0B:6E:21:09:9E:DB:BE:21:AC:27:13:43:CE:33:53:8C:EF:B9:C6:6E:85:BB:40",
];

export function GET() {
  return NextResponse.json(
    [{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: "me.numnum.app", sha256_cert_fingerprints: FINGERPRINTS } }],
    { headers: { "cache-control": "public, max-age=3600" } },
  );
}
