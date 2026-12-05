# frozen_string_literal: true

require "bundle/brewfile"
require "cask/cask_loader"
require "cask/config"
require "tap"
require "unpack_strategy"
require "utils/topological_hash"

output = $stdout.dup
$stdout = $stderr

def cask_key(name)
  name.to_s.split("/").last.downcase
end

def missing_ignored_cask(packages, ignored)
  Utils::TopologicalHash.graph_package_dependencies(packages).each_key do |package|
    next unless package.is_a?(Cask::Cask)
    next unless ignored.include?(cask_key(package.token))
    next if package.installed?

    return package.token
  end
  nil
end

ignored_count = Integer(ARGV.shift)
abort "Invalid ignored cask count" if ignored_count.negative? || ARGV.length < ignored_count

ignored = ARGV.shift(ignored_count)
ignored_keys = ignored.map { |name| cask_key(name) }
ignored_missing = false
ignored.each do |name|
  begin
    cask = Cask::CaskLoader.load(name)
    ignored_keys << cask_key(cask.token)
    ignored_keys.concat(cask.old_tokens.map { |token| cask_key(token) })
    ignored_missing ||= !cask.installed?
  rescue Cask::CaskUnavailableError
    ignored_missing = true
  end
end
ignored_keys.uniq!

mode = ARGV.shift
pending_taps = false
candidates = case mode
when "--brewfile"
  brewfile = Homebrew::Bundle::Brewfile.read(file: ARGV.fetch(0))
  pending_taps = brewfile.entries.any? { |entry| entry.type == :tap && !Tap.fetch(entry.name).installed? }
  brewfile.entries.select { |entry| entry.type == :cask }.map do |entry|
    [entry.name, entry.options.fetch(:full_name, entry.name), entry.options.fetch(:args, {})]
  end
when "--casks"
  ARGV.map { |name| [name, name, {}] }
else
  abort "Expected --brewfile or --casks"
end

archive_risks = {}
unresolved_strategies = []
if ignored_missing
  UnpackStrategy.send(:strategies).each do |strategy|
    begin
      dependencies = strategy.new("/tmp/dotfiles-cask-dependency-check").dependencies
      missing = missing_ignored_cask(dependencies, ignored_keys)
      archive_risks[strategy] = missing if missing
    rescue FormulaUnavailableError, Cask::CaskUnavailableError
      unresolved_strategies << strategy if pending_taps
    end
  end
end

candidates.each do |name, full_name, args|
  if ignored_keys.include?(cask_key(name))
    output.puts "BLOCKED\t#{name}"
    next
  end

  begin
    language = args.is_a?(Hash) ? args[:language] : nil
    config = if language
               Cask::Config.new(explicit: { languages: Array(language).flat_map { |value| value.to_s.split(",") } })
    end
    cask = Cask::CaskLoader.load(full_name, config: config)

    if ignored_keys.include?(cask_key(cask.token))
      warn "Skipping ignored cask: #{name}"
      output.puts "BLOCKED\t#{name}"
      next
    end

    missing = missing_ignored_cask(cask, ignored_keys)
    if missing
      warn "Skipping #{name}: it requires missing ignored cask #{missing}"
      output.puts "BLOCKED\t#{name}"
      next
    end

    strategy = cask.container&.type && UnpackStrategy.from_type(cask.container.type)
    risky = strategy ? archive_risks[strategy] : archive_risks.values.first
    unresolved = strategy ? unresolved_strategies.include?(strategy) : unresolved_strategies.any?
    if risky
      warn "Skipping #{name}: its archive may require missing ignored cask #{risky}"
      output.puts "BLOCKED\t#{name}"
    elsif unresolved
      warn "Skipping #{name} until its archive dependencies can be checked after tapping"
      output.puts "PENDING\t#{name}"
    end
  rescue StandardError => e
    warn "Cannot inspect #{name}'s dependencies: #{e.message}"
    if pending_taps
      output.puts "PENDING\t#{name}"
    else
      exit 1
    end
  end
end
output.puts "READY"
