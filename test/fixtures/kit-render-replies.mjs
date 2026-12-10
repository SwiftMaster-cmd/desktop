// Real reply markup from the Dec 8 chat (23:52 UTC), correlated with three render=0 events.
// Technical release status only; no personal records.
export const historyReply = "<script>\nkit.checks([[\"ok\",\"Tests\",\"692 pass\"],[\"ok\",\"Screen checks\",\"34/34\"],[\"ok\",\"Merged + pushed\",\"f71efe0\"],[\"wait\",\"On the TV\",\"after this reply ends\"]]);\nkit.compare([[\"Kept showing the previous exchange\",\"New message appears within ~1.5s\"],[\"Rechecked only if already busy\",\"Rechecks the open chat all the time\"],[\"Switched chats every 5s\",\"Every 2s\"]],{a:\"Before\",b:\"Now\"});\nkit.know({\"Should know\":[\"**What \\\"live\\\" means on the TV:** while I'm working, it shows my steps and to-do list as they happen, and each finished part of my reply lands within 1.5s. It doesn't show the reply word by word like the device you typed on. That would need the server to stream to every screen, and I can build that next if you want it.\",\"**Not checked on your TV yet.** The update applies once this reply ends. Send me something from your phone and watch.\"]});\n</script>\n";

// Same board structure as the Dec 10 reply (06:15 UTC), with synthetic text.
export const boardReply = `<script>
kit.checks([["ok","Preview","ready"],["wait","Published","queued"]]);
kit.board([
 {title:"Preview",value:"ready",span:2,ring:1,peek:()=>kit.rows([{title:"Chat",detail:"Content appears in place."},{title:"Home",detail:"A wide board uses the available columns."}])},
 {title:"Checks",value:"passed",bar:1,peek:()=>kit.note("All checks passed.","ok")},
 {title:"Draft",value:"saved",dots:[1,0,0,1,0,0,0],peek:()=>kit.steps(["Build","Check","Publish"])},
 {title:"Source",value:"saved",peek:()=>kit.note("The source is saved.")}
]);
kit.know({"Should know":["The preview is ready."]});
</script>`;
