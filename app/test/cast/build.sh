cd /tmp/claude-0/s/409963671795/scratchpad/ref/b
F="-std=c++20 -O1 -w -fno-rtti -I../os -Igen -Ishim -I/usr/include/jsoncpp -include cstdint -include cstring -include shim.h"
SRC="$(cd ../os; ls cast/streaming/*.cc cast/streaming/impl/*.cc cast/streaming/public/*.cc platform/base/*.cc platform/impl/{logging_posix,task_runner,udp_socket_posix,udp_socket_reader,socket_handle_posix,socket_handle_waiter,socket_handle_waiter_posix,time,socket_address,network_interface,network_interface_linux,platform_client,timeval_posix}.cc platform/api/*.cc util/{alarm,big_endian,bit_vector,simple_fraction,uuid}.cc util/json/json_{serialization,serialization_jsoncpp,value}.cc util/crypto/{openssl_util,random_bytes}.cc util/trace_logging/*.cc 2>/dev/null | grep -v 'test\|mock\|fuzzer')"
make -s -k -j4 -f - all <<MK
OBJ=$(for s in $SRC; do printf 'obj/%s.o ' $(echo $s | tr / _); done) obj/main.o obj/extra.o obj/input.o obj/remoting.o
all: \$(OBJ)
$(for s in $SRC; do printf 'obj/%s.o: ../os/%s\n\tclang++ %s -c $< -o $@\n' $(echo $s | tr / _) $s "$F"; done)
obj/extra.o: extra.cc
	clang++ $F -c extra.cc -o obj/extra.o
obj/main.o: main.cc
	clang++ $F -c main.cc -o obj/main.o
obj/input.o:
	clang++ $F -c gen/cast/streaming/input.pb.cc -o obj/input.o
obj/remoting.o:
	clang++ $F -c gen/cast/streaming/remoting.pb.cc -o obj/remoting.o
obj/stats.o:
	clang++ $F -c gen/cast/streaming/sender_stats.pb.cc -o
MK
clang++ obj/*.o -o castrecv -lprotobuf -lcrypto -lssl -ljsoncpp -lpthread
