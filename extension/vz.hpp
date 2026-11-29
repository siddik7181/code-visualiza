// vz.hpp: what an instrumented C++ program is compiled with (`-include vz.hpp`; see cpp-instrument.js).
//
// The instrumenter inserts, on the SAME line as the statement it precedes (so line numbers never move):
//   VZ_F("fn", line, params...);   at the top of a function body: the call, and (when the scope ends) the return
//   VZ_S(line, vars...);           before a statement: the variables in scope at that point
//   vz::ret(line, x); / vz::R2(line, (e)) / vz::R<T>(line, {..})   a returned value: logged, the return itself left as it was written
// Each is a JSON line on stderr, marked by \001 at its start (so the program's own stderr can't be taken for one); the program's stdout is flushed before
// each event, so the two keep their order.
// The real compiler works out every type: a value is shown by what it is (`dump`), never by what the instrumenter guessed.
#pragma once
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <iostream>
#include <list>
#include <map>
#include <new>
#include <queue>
#include <ranges>
#include <set>
#include <stack>
#include <string>
#include <string_view>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace vz {
// ---- which pointers are live heap objects. operator new / delete (at the bottom) record them, so a pointer is followed only if it is one:
// an uninitialized or dangling pointer is shown as an address and never dereferenced.
struct Tracker {
  std::unordered_set<void *> live;
  bool busy = false; // true while we allocate for ourselves (the set, the trace text): those allocations are not the program's
};
inline Tracker &T() {
  static Tracker *t = new (std::malloc(sizeof(Tracker))) Tracker();
  return *t;
}
struct Busy {
  bool was;
  Busy() : was(T().busy) { T().busy = true; }
  ~Busy() { T().busy = was; }
};

// ---- what a type is
template <class X, class = void> struct has_begin : std::false_type {};
template <class X> struct has_begin<X, std::void_t<decltype(std::begin(std::declval<const X &>())), decltype(std::end(std::declval<const X &>()))>> : std::true_type {};
template <class X, class = void> struct has_mapped : std::false_type {};
template <class X> struct has_mapped<X, std::void_t<typename X::mapped_type>> : std::true_type {};
template <class X, class = void> struct has_key : std::false_type {};
template <class X> struct has_key<X, std::void_t<typename X::key_type>> : std::true_type {};
template <class X> struct is_pair : std::false_type {};
template <class A, class B> struct is_pair<std::pair<A, B>> : std::true_type {};
template <class X> struct is_stack : std::false_type {};
template <class A, class B> struct is_stack<std::stack<A, B>> : std::true_type {};
template <class X> struct is_queue : std::false_type {};
template <class A, class B> struct is_queue<std::queue<A, B>> : std::true_type {};
template <class X> struct is_pq : std::false_type {};
template <class A, class B, class C> struct is_pq<std::priority_queue<A, B, C>> : std::true_type {};
// a class the instrumenter described: vz_visit(const Cls &, Vis &) calls v.cls("Cls") then v("field", value) for each field
struct NullVis {
  void cls(const char *) {}
  template <class X> void operator()(const char *, const X &) {}
};
template <class X, class = void> struct has_visit : std::false_type {};
template <class X> struct has_visit<X, std::void_t<decltype(vz_visit(std::declval<const X &>(), std::declval<NullVis &>()))>> : std::true_type {};

// the container under a std::stack / queue / priority_queue (they have no iterators; their protected member `c` is the container)
template <class A> const typename A::container_type &under(const A &a) {
  struct H : A {
    static const typename A::container_type &get(const A &x) { return x.*(&H::c); }
  };
  return H::get(a);
}

// ---- turning a value into JSON
constexpr int MAX_ITEMS = 64, MAX_OBJECTS = 150;
constexpr long MAX_STEPS = 1500; // a longer run stops (it also stops a loop that never ends); the same limit as the other languages
constexpr int MAX_CELLS = 3000, MAX_STR = 80; // what one step shows in all (containers nest, so a count per container isn't a bound), and of a string
struct Out {
  std::string heap; // "id": {object}, ...: the live objects the step's pointers reach
  std::set<std::string> seen;
  int budget = MAX_OBJECTS, cells = MAX_CELLS;
};
// a JSON string; with `cap`, the first `cap` bytes (not cutting a character) and an ellipsis
inline void str(std::string &s, std::string_view x, size_t cap = (size_t)-1) {
  s += '"';
  size_t n = x.size();
  bool cut = n > cap;
  if (cut) { n = cap; while (n > 0 && ((unsigned char)x[n] & 0xC0) == 0x80) n--; }
  for (size_t i = 0; i < n; i++) {
    unsigned char c = x[i];
    if (c == '"' || c == '\\') { s += '\\'; s += (char)c; }
    else if (c == '\n') s += "\\n";
    else if (c < 0x20) { char b[8]; std::snprintf(b, sizeof b, "\\u%04x", c); s += b; }
    else s += (char)c;
  }
  if (cut) s += "…";
  s += '"';
}
// an integer as text (std::to_string has no 128-bit overload)
template <class D> std::string istr(D v) {
  if constexpr (sizeof(D) <= 8) return std::to_string(v);
  else {
    using U = std::make_unsigned_t<D>;
    bool neg = v < 0;
    U u = neg ? (U)0 - (U)v : (U)v;
    std::string r;
    do { r += char('0' + (int)(u % 10)); u /= 10; } while (u);
    if (neg) r += '-';
    return std::string(r.rbegin(), r.rend());
  }
}
template <class X> void dump(std::string &s, Out &o, const X &v);
// An object's identity: its address and its type. (An object and its first member share an address, never a type: a struct and the vector it
// starts with, a 2D array and its first row.)
template <class X> struct Tag { static char c; };
template <class X> char Tag<X>::c = 0;
template <class X> std::string idstr(const X *p) {
  char b[64];
  std::snprintf(b, sizeof b, "0x%lx.%lx", (unsigned long)(std::uintptr_t)p, (unsigned long)(std::uintptr_t)&Tag<std::remove_cv_t<X>>::c);
  return b;
}
// `,"@":"id"`: so the same vector seen through a reference in two frames is one object
template <class X> void at(std::string &s, const X &v) { s += ",\"@\":\"" + idstr(std::addressof(v)) + "\""; }
template <class X, class = void> struct has_size : std::false_type {};
template <class X> struct has_size<X, std::void_t<decltype(std::declval<const X &>().size())>> : std::true_type {};
template <class X> size_t count(const X &v) { if constexpr (has_size<X>::value) return v.size(); else return (size_t)std::distance(std::begin(v), std::end(v)); }

struct Vis {
  std::string &s; Out &o; bool first = true;
  void cls(const char *n) { s += "{\"o\":\""; s += n; s += "\",\"f\":{"; }
  template <class X> void operator()(const char *name, const X &v) {
    if (!first) s += ',';
    first = false; str(s, name); s += ':'; dump(s, o, v);
  }
};
template <class X, class It, class End> void items(std::string &s, Out &o, const char *open, const X &whole, It b, End e) {
  s += open; int n = 0;
  for (; b != e && n < MAX_ITEMS && o.cells > 0; ++b, ++n, --o.cells) {
    if (n) s += ',';
    dump(s, o, *b);
  }
  s += "],\"n\":" + std::to_string(count(whole)); at(s, whole); s += "}";
}
template <class X> void dump(std::string &s, Out &o, const X &v) {
  using D = std::remove_cv_t<X>;
  if constexpr (std::is_same_v<D, bool>) s += v ? "true" : "false";
  else if constexpr (std::is_same_v<D, char>) str(s, std::string(1, v));
  else if constexpr (std::is_integral_v<D>) {
    // a number JavaScript can't hold exactly is sent as text
    if constexpr (sizeof(D) >= 8) {
      if (v > (D)9007199254740991LL || (std::is_signed_v<D> && v < (D)-9007199254740991LL)) { s += "{\"x\":\""; s += istr(v); s += "\"}"; return; }
    }
    s += istr(v);
  }
  else if constexpr (std::is_floating_point_v<D>) {
    if (std::isnan(v)) s += "{\"x\":\"nan\"}";
    else if (std::isinf(v)) s += v > 0 ? "{\"x\":\"inf\"}" : "{\"x\":\"-inf\"}";
    else { char b[40]; std::snprintf(b, sizeof b, "%.10g", (double)v); s += b; }
  }
  else if constexpr (std::is_enum_v<D>) s += std::to_string((long long)v);
  else if constexpr (std::is_same_v<D, std::nullptr_t>) s += "null";
  else if constexpr (std::is_same_v<D, std::string> || std::is_same_v<D, std::string_view>) str(s, std::string_view(v), MAX_STR);
  else if constexpr (std::is_pointer_v<D>) {
    using P = std::remove_cv_t<std::remove_pointer_t<D>>;
    if (v == nullptr) { s += "null"; return; }
    if constexpr (std::is_class_v<P> && has_visit<P>::value) {
      if (T().live.count((void *)v)) { // a live heap object: shown once, in the step's heap
        std::string id = idstr(v);
        s += "{\"r\":\"" + id + "\"}";
        if (o.seen.insert(id).second && o.budget-- > 0) {
          std::string e; dump(e, o, *v);
          o.heap += (o.heap.empty() ? "" : ","); o.heap += "\"" + id + "\":" + e;
        }
        return;
      }
    }
    char buf[32]; std::snprintf(buf, sizeof buf, "0x%lx", (unsigned long)(std::uintptr_t)v);
    s += "{\"p\":\""; s += buf; s += "\"}"; // an address we don't follow (a stack object, dangling, uninitialized, malloc'd)
  }
  else if constexpr (is_pair<D>::value) { s += "{\"pair\":["; dump(s, o, v.first); s += ','; dump(s, o, v.second); s += "]}"; }
  else if constexpr (has_visit<D>::value) { Vis vis{s, o}; vz_visit(v, vis); s += "}"; at(s, v); s += "}"; }
  else if constexpr (is_stack<D>::value) items(s, o, "{\"stack\":[", under(v), under(v).begin(), under(v).end());
  else if constexpr (is_queue<D>::value) items(s, o, "{\"queue\":[", under(v), under(v).begin(), under(v).end());
  else if constexpr (is_pq<D>::value) items(s, o, "{\"heap\":[", under(v), under(v).begin(), under(v).end());
  else if constexpr (std::ranges::view<D> && !std::ranges::contiguous_range<D>) s += "\"<view>\""; // (iterating a lazy view runs its code, and may never end)
  else if constexpr (has_begin<D>::value && has_mapped<D>::value) {
    s += "{\"m\":["; int n = 0;
    for (auto &kv : v) {
      if (n >= MAX_ITEMS || o.cells <= 0) break;
      o.cells--;
      if (n++) s += ',';
      s += '['; dump(s, o, kv.first); s += ','; dump(s, o, kv.second); s += ']';
    }
    s += "],\"n\":" + std::to_string(count(v)); at(s, v); s += "}";
  }
  else if constexpr (has_begin<D>::value && has_key<D>::value) items(s, o, "{\"s\":[", v, v.begin(), v.end());
  else if constexpr (has_begin<D>::value) items(s, o, "{\"l\":[", v, std::begin(v), std::end(v));
  else s += "\"<?>\"";
}

// ---- the events
struct Frame;
inline Frame *&top() { static Frame *t = nullptr; return t; }
inline long &steps() { static long n = 0; return n; }
inline void emit(const std::string &s) {
  std::cout.flush(); std::fflush(stdout); // the program's output so far comes before this event
  std::fputc('\001', stderr); std::fputs(s.c_str(), stderr); std::fputc('\n', stderr); // (\001 marks a trace line; the program's own stderr may come before it on the line)
}
inline void step() { // one more step; too many stops the run
  if (++steps() > MAX_STEPS) { emit("{\"k\":\"cut\"}"); std::_Exit(3); }
}
inline std::vector<std::string> split(const char *names) { // "a, b, c" -> {a, b, c}
  std::vector<std::string> r; std::string cur;
  for (const char *p = names;; ++p) {
    if (*p == ',' || *p == 0) { if (!cur.empty()) r.push_back(cur); cur.clear(); if (!*p) break; }
    else if (*p != ' ') cur += *p;
  }
  return r;
}
template <class... Ts> std::string vars(Out &o, const char *names, const Ts &...vals) {
  std::string out; auto ns = split(names); size_t i = 0;
  ((out += (i ? "," : ""), str(out, i < ns.size() ? ns[i] : "?"), out += ':', dump(out, o, vals), ++i), ...);
  return out;
}
struct Frame {
  const char *fn; int line; bool returned = false; Frame *up;
  template <class... Ts> Frame(const char *f, int l, const char *names, const Ts &...vals) : fn(f), line(l), up(top()) {
    Busy busy; step(); top() = this;
    Out o; std::string v = vars(o, names, vals...);
    emit(std::string("{\"k\":\"E\",\"fn\":\"") + f + "\",\"line\":" + std::to_string(l) + ",\"vars\":{" + v + "},\"heap\":{" + o.heap + "}}");
  }
  ~Frame() { // (a function that ends without a return statement returns here)
    Busy busy;
    if (!returned) { step(); emit("{\"k\":\"R\",\"line\":" + std::to_string(line) + ",\"void\":true}"); }
    emit("{\"k\":\"L\"}");
    top() = up;
  }
};
template <class... Ts> void S(int line, const char *names, const Ts &...vals) {
  Busy busy; step();
  if (top()) top()->line = line; // (an implicit return is shown at the last line that ran)
  Out o; std::string v = vars(o, names, vals...);
  emit("{\"k\":\"S\",\"line\":" + std::to_string(line) + ",\"vars\":{" + v + "},\"heap\":{" + o.heap + "}}");
}
// A returned value: logged by reference, and nothing else (so `return x;` keeps its implicit move, and its copy elision: the instrumenter puts
// `vz::ret(line, x);` before a `return x;` and leaves the return as written).
template <class X> void ret(int line, const X &v) {
  Busy busy; step();
  Out o; std::string s; dump(s, o, v);
  emit("{\"k\":\"R\",\"line\":" + std::to_string(line) + ",\"v\":" + s + ",\"heap\":{" + o.heap + "}}");
  if (top()) top()->returned = true;
}
// `return f(x);` becomes `return vz::R2(line, (f(x)));`: logged, then passed on as it came (a reference stays a reference, a temporary a temporary)
template <class X> X &&R2(int line, X &&v) { ret(line, v); return std::forward<X>(v); }
// `return {a, b};` becomes `return vz::R<T>(line, {a, b});` (a braced list has no type of its own: T is the function's)
template <class X> X R(int line, X v) { ret(line, v); return v; }
// the value of the input's last expression (the call being traced)
template <class F> void result(F &&f) {
  if constexpr (std::is_void_v<decltype(f())>) f();
  else {
    auto &&r = f();
    Busy busy; Out o; std::string s; dump(s, o, r);
    emit("{\"k\":\"V\",\"v\":" + s + ",\"heap\":{" + o.heap + "}}");
  }
}
} // namespace vz

#define VZ_S(line, ...) vz::S(line, #__VA_ARGS__ __VA_OPT__(, ) __VA_ARGS__)
#define VZ_F(fn, line, ...) vz::Frame _vzf(fn, line, #__VA_ARGS__ __VA_OPT__(, ) __VA_ARGS__)

// ---- track the program's allocations (so a pointer can be told live from garbage)
void *operator new(std::size_t n) {
  void *p = std::malloc(n ? n : 1);
  if (!p) std::abort();
  auto &t = vz::T();
  if (!t.busy) { t.busy = true; t.live.insert(p); t.busy = false; }
  return p;
}
void operator delete(void *p) noexcept {
  if (!p) return;
  auto &t = vz::T();
  if (!t.busy) { t.busy = true; t.live.erase(p); t.busy = false; }
  std::free(p);
}
void operator delete(void *p, std::size_t) noexcept { ::operator delete(p); }
void *operator new[](std::size_t n) { return ::operator new(n); }
void operator delete[](void *p) noexcept { ::operator delete(p); }
void operator delete[](void *p, std::size_t) noexcept { ::operator delete(p); }
