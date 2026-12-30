// Prüfempfänger: Googles openscreen-Empfänger mit stdin/stdout als Steuerkanal
#include <cstdio>
#include <iostream>
#include <thread>
#include <fstream>
#include "cast/common/public/message_port.h"
#include "cast/streaming/public/environment.h"
#include "cast/streaming/public/receiver_session.h"
#include "cast/streaming/public/receiver.h"
#include "platform/api/time.h"
#include "platform/api/task_runner_deleter.h"
#include "platform/impl/platform_client.h"
#include "platform/impl/task_runner.h"
#include "platform/impl/logging.h"
using namespace openscreen; using namespace openscreen::cast;
struct Port : MessagePort {
  Client* c = nullptr;
  void SetClient(Client& x) override { c = &x; }
  void ResetClient() override { c = nullptr; }
  void PostMessage(const std::string& d, const std::string& ns, const std::string& m) override { std::cout << ns << "\t" << m << std::endl; }
};
struct Track : Receiver::Consumer {
  Receiver* r; std::ofstream f; bool video; int n = 0, keys = 0, skipped = 0; int64_t last = -1; double late = -1e9, early = 1e9; int64_t bytes = 0;
  Track(Receiver* r, const char* p, bool v) : r(r), f(p, std::ios::binary), video(v) { r->SetConsumer(this); r->SetPlayerProcessingTime(std::chrono::milliseconds(10)); }
  void OnFramesReady(size_t) override {
    while (auto n1 = r->AdvanceToNextFrame()) {
      std::vector<uint8_t> b(*n1); EncodedFrame e = r->ConsumeNextFrame(b); n++; bytes += e.data.size();
      if (e.dependency == EncodedFrame::Dependency::kKeyFrame) keys++;
      int64_t id = e.frame_id - FrameId::first(); if (last >= 0 && id != last + 1) skipped += id - last - 1; last = id;
      double d = std::chrono::duration<double, std::milli>(e.reference_time - Clock::now()).count(); late = std::max(late, d); early = std::min(early, d);
      if (video) f.write((const char*)e.data.data(), e.data.size()); else { uint32_t l = e.data.size(); f.write((char*)&l, 4); f.write((const char*)e.data.data(), l); }
    }
    f.flush();
  }
  void print() { std::cerr << "STAT {\"spur\":\"" << (video ? "video" : "audio") << "\",\"bilder\":" << n << ",\"key\":" << keys << ",\"fehlend\":" << skipped << ",\"bytes\":" << bytes << ",\"vorlauf\":[" << (int)early << "," << (int)late << "]}" << std::endl; early = 1e9; late = -1e9; }
};
struct App : ReceiverSession::Client {
  std::unique_ptr<Track> v, a;
  void OnNegotiated(const ReceiverSession*, ReceiverSession::ConfiguredReceivers r) override {
    if (r.video_receiver) v = std::make_unique<Track>(r.video_receiver.get(), "video.h264", true);
    if (r.audio_receiver) a = std::make_unique<Track>(r.audio_receiver.get(), "audio.bin", false);
    std::cerr << "NEGOTIATED" << std::endl; }
  void OnReceiversDestroying(const ReceiverSession*, ReceiversDestroyingReason) override { v.reset(); a.reset(); std::cerr << "ENDE" << std::endl; }
  void OnError(const ReceiverSession*, const Error& e) override { std::cerr << "ERROR " << e.ToString() << std::endl; }
};
int main() {
  SetLogLevel(LogLevel::kWarning);
  auto tr = new TaskRunnerImpl(&Clock::now); PlatformClientImpl::Create(std::chrono::milliseconds(50), std::unique_ptr<TaskRunnerImpl>(tr));
  App app; Port port; std::unique_ptr<Environment> env; std::unique_ptr<ReceiverSession> s;
  tr->PostTask([&] {
    env = std::make_unique<Environment>(&Clock::now, *tr, IPEndpoint{IPAddress(127, 0, 0, 1), 0});
    ReceiverConstraints c; c.video_codecs = {VideoCodec::kH264}; c.audio_codecs = {AudioCodec::kOpus};
    s = std::make_unique<ReceiverSession>(app, *env, port, std::move(c)); });
  std::thread in([&] { std::string l; while (std::getline(std::cin, l)) { auto t = l.find('\t'); auto ns = l.substr(0, t), m = l.substr(t + 1);
      if (ns == "stat") tr->PostTask([&] { if (app.v) app.v->print(); if (app.a) app.a->print(); });
      else if (ns == "key") tr->PostTask([&] { if (app.v) app.v->r->RequestKeyFrame(); });
      else tr->PostTask([&port, ns, m] { if (port.c) port.c->OnMessage("sender-0", ns, m); }); } _exit(0); });
  tr->RunUntilStopped();
}
