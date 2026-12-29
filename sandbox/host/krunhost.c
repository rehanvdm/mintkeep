// Starts the VM for the CLI tools and joins its only connection to MintKeep's stdin and stdout.
// args: run-folder memMB cpus kernel-cmdline [-d path-the-VM-may-not-read]... [disk]...
//
// The kernel and the boot file are sections of this program, so the code signature covers them. libkrun is linked in.
#include "libkrun.h"
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <mach-o/getsect.h>
#include <mach-o/ldsyms.h>
#include <pthread.h>
#include <sandbox.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#define SOCK "k.sock" // relative, because macOS allows only 104 characters

static void die(const char *what, int err) {
  fprintf(stderr, "%s: %s\n", what, strerror(err));
  exit(1);
}
#define OK(x) do { int r = (x); if (r < 0) die(#x, -r); } while (0)

static void write_all(int fd, const char *b, size_t n) {
  while (n > 0) {
    ssize_t w = write(fd, b, n);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) exit(0); // MintKeep or the VM is gone
    b += w, n -= w;
  }
}

struct pair { int from, to; };
static void *pump(void *p) {
  struct pair q = *(struct pair *)p;
  char *b = malloc(65536);
  ssize_t n;
  while ((n = read(q.from, b, 65536)) > 0 || (n < 0 && errno == EINTR)) if (n > 0) write_all(q.to, b, n);
  exit(0);
}

static int in, out, listener;
// libkrun connects from this process. Every other program is refused, and the socket has no name after that.
static void *door(void *unused) {
  int c;
  for (;;) {
    if ((c = accept(listener, 0, 0)) < 0) { if (errno == EINTR || errno == ECONNABORTED) continue; die("accept", errno); }
    pid_t pid = 0;
    socklen_t n = sizeof pid;
    if (!getsockopt(c, SOL_LOCAL, LOCAL_PEERPID, &pid, &n) && pid == getpid()) break;
    close(c);
  }
  close(listener);
  unlink(SOCK);
  static struct pair a, b;
  a = (struct pair){c, out}, b = (struct pair){in, c};
  pthread_t t;
  pthread_create(&t, 0, pump, &a);
  return pump(&b);
}

static const char *section(const char *name, unsigned long *size) {
  uint8_t *p = getsectiondata(&_mh_execute_header, "__BOOT", name, size);
  if (!p) { fprintf(stderr, "no %s in this program\n", name); exit(1); }
  return (const char *)p;
}

// libkrun wants file paths. These two give it the bytes without a file, so no other program can change them.
static char *fd_path(int fd) { char *p; asprintf(&p, "/dev/fd/%d", fd); return p; }
static int kernel_to;
static void *send_kernel(void *unused) {
  unsigned long n;
  const char *p = section("__kernel", &n);
  write_all(kernel_to, p, n);
  close(kernel_to);
  return 0;
}
static char *kernel(void) {
  int p[2];
  if (pipe(p)) die("pipe", errno);
  kernel_to = p[1];
  pthread_t t;
  pthread_create(&t, 0, send_kernel, 0);
  return fd_path(p[0]);
}
// libkrun asks for the size of this one first. A socket gives the number of bytes that wait in it.
static char *initrd(void) {
  unsigned long n;
  const char *b = section("__initrd", &n);
  int s[2], size = (int)n + 65536;
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, s) || setsockopt(s[0], SOL_SOCKET, SO_SNDBUF, &size, sizeof size) || setsockopt(s[1], SOL_SOCKET, SO_RCVBUF, &size, sizeof size)) die("boot file", errno);
  write_all(s[0], b, n);
  close(s[0]);
  return fd_path(s[1]);
}

// A second wall around the VM, for a bug in libkrun or Linux: no network, no other programs, and no access to these paths.
static char rules[16384];
static void rule(const char *f, ...) {
  va_list a;
  size_t n = strlen(rules);
  va_start(a, f);
  if (vsnprintf(rules + n, sizeof rules - n, f, a) >= (int)(sizeof rules - n)) { fprintf(stderr, "too many paths\n"); exit(1); }
  va_end(a);
}
static const char *quoted(const char *p) {
  static char q[2 * PATH_MAX];
  char *o = q;
  for (; *p && o < q + sizeof q - 3; p++) { if (*p == '"' || *p == '\\') *o++ = '\\'; *o++ = *p; }
  *o = 0;
  return q;
}
static void wall(void) {
  char cwd[PATH_MAX], *err = 0;
  if (!getcwd(cwd, sizeof cwd)) die("folder", errno);
  rule("(deny network*)(allow network* (literal \"%s/" SOCK "\"))(deny process-exec*)(deny process-fork)", quoted(cwd));
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
  if (sandbox_init(rules, 0, &err)) { fprintf(stderr, "sandbox: %s\n", err); exit(1); }
#pragma clang diagnostic pop
}

int main(int argc, char **a) {
  if (argc < 5) { fprintf(stderr, "MintKeep starts this program.\n"); return 2; }
  signal(SIGPIPE, SIG_IGN);
  if (chdir(a[1])) die(a[1], errno);
  in = dup(0), out = dup(1);
  int null = open("/dev/null", O_RDWR), log = open("console.log", O_CREAT | O_TRUNC | O_WRONLY | O_NOFOLLOW, 0600), quiet[2];
  if (log < 0 || pipe(quiet)) die("console.log", errno);
  dup2(null, 0), dup2(null, 1);
  krun_init_log(log, KRUN_LOG_LEVEL_ERROR, KRUN_LOG_STYLE_NEVER, 0);
  int x = krun_create_ctx();
  OK(x);
  OK(krun_set_vm_config(x, atoi(a[3]), atoi(a[2])));
  OK(krun_disable_implicit_console(x));
  OK(krun_add_serial_console_default(x, quiet[0], log));
  OK(krun_set_balloon_free_page_reporting_mode(x, KRUN_FREE_PAGE_REPORTING_MODE_REPLACE)); // gives memory back to the Mac
  OK(krun_disable_implicit_vsock(x));
  OK(krun_add_vsock(x, 0));
  OK(krun_add_virtiofs4(x, "mac", "/", 0, 0, KRUN_SEMANTICS_LINUX_SIMPLIFIED)); // each command sees only the folders that MintKeep picks
  rule("(version 1)(allow default)");
  int i = 5;
  for (; i + 1 < argc && (!strcmp(a[i], "-d") || !strcmp(a[i], "-p")); i += 2) {
    const char *p = quoted(a[i + 1]);
    rule("(deny file* (subpath \"%s\"))", p);
    if (a[i][1] == 'p') rule("(allow file-read-metadata (literal \"%s\"))(allow file-read* (require-all (subpath \"%s\") (regex #\"[.]pub$\")))", p, p);
  }
  // The images are in MintKeep's own folder, which is one of the paths above.
  for (int d = 0; i < argc; i++, d++) { char id[8]; snprintf(id, sizeof id, "d%d", d); rule("(allow file-read* (literal \"%s\"))", quoted(a[i])); OK(krun_add_disk(x, strdup(id), a[i], 1)); }
  OK(krun_set_kernel(x, kernel(), KRUN_KERNEL_FORMAT_RAW, initrd(), a[4]));
  struct sockaddr_un u = {.sun_family = AF_UNIX, .sun_path = SOCK};
  unlink(SOCK);
  listener = socket(AF_UNIX, SOCK_STREAM, 0);
  if (bind(listener, (void *)&u, sizeof u) || listen(listener, 4)) die("listen", errno);
  OK(krun_add_vsock_port(x, 5000, SOCK));
  pthread_t t;
  pthread_create(&t, 0, door, 0);
  wall();
  OK(krun_start_enter(x)); // returns only after an error
  return 1;
}
