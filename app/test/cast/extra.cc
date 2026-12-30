#include "util/base64.h"
#include "util/crypto/sha2.h"
#include <openssl/evp.h>
#include <openssl/sha.h>
namespace openscreen {
namespace base64 {
std::string Encode(ByteView v) { std::string s(4 * ((v.size() + 2) / 3) + 1, 0); s.resize(EVP_EncodeBlock((unsigned char*)s.data(), v.data(), v.size())); return s; }
bool Decode(std::string_view, std::vector<uint8_t>*) { return false; }
}
}
namespace openscreen {
namespace cast { std::string MakeUniqueSessionId(const char* p) { return std::string(p) + "-1"; } } }
