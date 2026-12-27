# stands in: Homebrew, which is never installed or called by a test. It has only the words that the
# cask of the release uses, and it writes down what each of them was given.
# Called as: ruby homebrew_cask_stand_in.rb CASK
require "json"

class Cask
  WORDS = %i[version sha256 url name desc homepage depends_on app uninstall caveats].freeze

  def said
    @said ||= {}
  end

  WORDS.each do |word|
    define_method(word) { |*given, **named| (said[word] ||= []).push(*given, *(named.empty? ? [] : [named])) }
  end
end

def cask(token, &block)
  made = Cask.new
  made.instance_eval(&block)
  puts JSON.generate(made.said.merge(token: token))
end

load ARGV[0]
