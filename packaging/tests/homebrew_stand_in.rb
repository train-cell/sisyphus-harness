# stands in: Homebrew, which is never installed or called by a test. It has only the words that the
# formula of the release uses, with the meaning that Homebrew's own documentation gives them.
# Called as: ruby homebrew_stand_in.rb FORMULA PREFIX NODE PYTHON, in the folder of the unpacked archive.
require "fileutils"
require "pathname"

class Pathname
  def install(*sources)
    mkpath
    sources.flatten.each { |source| FileUtils.mv(source, self) }
  end

  def write_exec_script(target)
    mkpath
    script = self + Pathname(target).basename
    script.write("#!/bin/bash\nexec \"#{target}\" \"$@\"\n")
    script.chmod(0o755)
  end
end

class Formula
  Named = Struct.new(:opt_bin)

  class << self
    attr_reader :needs

    def [](name)
      { "node" => Named.new(Pathname(ARGV[2])), "python@3.12" => Named.new(Pathname(ARGV[3])) }.fetch(name)
    end

    %i[desc homepage url version sha256 license test].each { |word| define_method(word) { |*| nil } }

    def depends_on(what)
      (@needs ||= []) << what
    end
  end

  def libexec
    Pathname(ARGV[1])/"libexec"
  end

  def bin
    Pathname(ARGV[1])/"bin"
  end
end

load ARGV[0]
made = ObjectSpace.each_object(Class).find { |one| one < Formula }
abort "the formula does not ask for Node and Python" unless (["node", "python@3.12"] - made.needs).empty?
made.new.install
