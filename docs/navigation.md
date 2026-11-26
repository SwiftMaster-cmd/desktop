# Navigation shortcuts

The Tools page has independent sidebar and bottom-bar controls. Bottom shortcuts use the device-local `desktop.bottom-tools.v1` preference; sidebar shortcuts retain their existing key and behavior. The new bottom preference intentionally does not inherit Notes/Plan from the previously hardcoded mobile navigation.

Home and Tools are permanent anchors. Up to three selected tools appear between them, initially Settings only. An explicit empty array keeps just the anchors. The Tools page includes Settings so it can also be removed/re-added. Manage shortcuts expands the ordering/removal controls; tool tiles expose Add to bar / Remove from bar buttons. Preferences persist on this browser/device, not in Firebase or across devices.

The current tool registry validates stored IDs. Unknown/unavailable tools, duplicates and anchor IDs are filtered out. The active tool matches an exact selected view before falling back to Notes subviews or Tools. Custom bottom shortcuts remain independent from desktop sidebar pins. Browser storage failures keep the session usable and display a saving warning.
