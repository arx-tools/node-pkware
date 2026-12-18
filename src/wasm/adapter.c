#include <stddef.h>

#include "pklib.h"

static TDcmpStruct work;
static TCmpStruct implodeWork;

void *memcpy(void *destination, const void *source, size_t count) {
    unsigned char *to = (unsigned char *)destination;
    const unsigned char *from = (const unsigned char *)source;
    for (size_t i = 0; i < count; i++) to[i] = from[i];
    return destination;
}

void *memmove(void *destination, const void *source, size_t count) {
    unsigned char *to = (unsigned char *)destination;
    const unsigned char *from = (const unsigned char *)source;
    if (to < from) {
        for (size_t i = 0; i < count; i++) to[i] = from[i];
    } else {
        for (size_t i = count; i > 0; i--) to[i - 1] = from[i - 1];
    }
    return destination;
}

void *memset(void *destination, int value, size_t count) {
    unsigned char *to = (unsigned char *)destination;
    for (size_t i = 0; i < count; i++) to[i] = (unsigned char)value;
    return destination;
}

__attribute__((import_module("env"), import_name("readBuffer")))
extern unsigned int read_buffer(char *buffer, unsigned int *size, void *param);

__attribute__((import_module("env"), import_name("writeBuffer")))
extern void write_buffer(char *buffer, unsigned int *size, void *param);

__attribute__((export_name("decode"))) unsigned int decode(void) {
    memset(&work, 0, sizeof(work));
    return explode(read_buffer, write_buffer, (char *)&work, 0);
}

__attribute__((export_name("encode"))) unsigned int encode(unsigned int compressionType, unsigned int dictionarySize) {
    memset(&implodeWork, 0, sizeof(implodeWork));
    return implode(read_buffer, write_buffer, (char *)&implodeWork, 0, &compressionType, &dictionarySize);
}
