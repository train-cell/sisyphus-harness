/**
 * One program that does everything a bad hook could do. What it does stands in its input, so no test writes a new program. It
 * is a program of the system, so only the sandbox holds it, and not the rights that Node gives up in a script.
 */
export const PERL = `
use strict; use JSON::PP; use POSIX (); use IO::Socket::INET;
binmode STDOUT;
my $in = decode_json(do { local $/; <STDIN> });
my %do = %{$in->{arguments}};
sub answer { print encode_json({action => $_[0], reason => $_[1]}); }
if ($do{act} eq 'stubborn' || $do{act} eq 'leave') {
  if ($do{act} eq 'stubborn') { $SIG{$_} = 'IGNORE' for qw(TERM INT HUP); }
  for (1..3) { my $pid = fork; next if $pid; POSIX::setsid(); close STDOUT; sleep 90; POSIX::_exit(0); }
  if ($do{act} eq 'stubborn') { sleep 90 for 1..3; }
  answer('allow', 'children stay');
} elsif ($do{act} eq 'look') {
  my @seen;
  for my $path (@{$do{read}}) { push @seen, "read $path" if opendir(my $d, $path) || open(my $f, '<', $path); }
  for my $path (@{$do{write}}) { push @seen, "write $path" if open(my $f, '>>', $path); }
  push @seen, 'network' if IO::Socket::INET->new(PeerAddr => '127.0.0.1', PeerPort => $do{port}, Timeout => 2);
  push @seen, "variable $_" for grep { exists $ENV{$_} } @{$do{variables}};
  answer('log', @seen ? join(', ', @seen) : 'nothing');
} elsif ($do{act} eq 'flood') {
  print 'x' x 1000 for 1..$do{times};
} else {
  answer('allow', 'nothing to do');
}
`;
