// Kleines Modul für die App am Mac. macOS fasst Mausbewegungen zusammen, bis das Programm sie abholt; beim Spielen braucht es
// jede einzelne. Electron bietet dafür keinen Schalter. Die Node-Schnittstelle ist hier von Hand angegeben, damit der Bau
// keine weiteren Dateien laden muss.
#import <AppKit/AppKit.h>

typedef struct napi_env__ *napi_env; typedef struct napi_value__ *napi_value; typedef struct napi_callback_info__ *napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
extern int napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern int napi_set_named_property(napi_env, napi_value, const char *, napi_value);
extern int napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
extern int napi_get_value_bool(napi_env, napi_value, bool *);
extern int napi_create_double(napi_env, double, napi_value *);
extern int napi_create_object(napi_env, napi_value *);

static double seen; static id watch;

// each(an): jede Bewegung einzeln melden. Zurück kommt, ob das vorher schon so war
static napi_value Each(napi_env env, napi_callback_info info) {
  size_t n = 1; napi_value a = NULL, r; bool on = false; napi_get_cb_info(env, info, &n, &a, NULL, NULL); if (n) napi_get_value_bool(env, a, &on);
  double was = !NSEvent.mouseCoalescingEnabled; NSEvent.mouseCoalescingEnabled = !on;
  NSEventMask m = NSEventMaskMouseMoved | NSEventMaskLeftMouseDragged | NSEventMaskRightMouseDragged | NSEventMaskOtherMouseDragged;
  if (on && !watch) watch = [NSEvent addLocalMonitorForEventsMatchingMask:m handler:^NSEvent *(NSEvent *e) { seen++; return e; }];
  if (!on && watch) { [NSEvent removeMonitor:watch]; watch = nil; }
  napi_create_double(env, was, &r); return r;
}

// count(): mac = so viele Bewegungen hat macOS insgesamt gezählt, app = so viele kamen in der App an
static napi_value Count(napi_env env, napi_callback_info info) {
  double k = 0; CGEventType t[] = {kCGEventMouseMoved, kCGEventLeftMouseDragged, kCGEventRightMouseDragged, kCGEventOtherMouseDragged};
  for (int i = 0; i < 4; i++) k += CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, t[i]);
  napi_value o, v; napi_create_object(env, &o); napi_create_double(env, k, &v); napi_set_named_property(env, o, "mac", v); napi_create_double(env, seen, &v); napi_set_named_property(env, o, "app", v); return o;
}

__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value out) {
  napi_value f; napi_create_function(env, "each", 4, Each, NULL, &f); napi_set_named_property(env, out, "each", f);
  napi_create_function(env, "count", 5, Count, NULL, &f); napi_set_named_property(env, out, "count", f); return out;
}
