import Foundation
import Translation

// Isolate system framework availability from the main app on earlier macOS.
@main struct LocalTranslation {
    static func main() async {
        guard #available(macOS 26.0, *) else { exit(10) }
        let source = Locale.Language(identifier: "en")
        let target = Locale.Language(identifier: "zh-Hans")
        let availability = await LanguageAvailability().status(from: source, to: target)
        guard availability == .installed else { exit(11) }
        if CommandLine.arguments.contains("--status") { return }
        let data = FileHandle.standardInput.readDataToEndOfFile()
        guard let input = String(data: data, encoding: .utf8), !input.isEmpty else { exit(12) }
        let session = TranslationSession(installedSource: source, target: target)
        do {
            if CommandLine.arguments.contains("--lines") {
                let lines = try JSONDecoder().decode([String].self, from: data)
                var results = [String?]()
                for line in lines {
                    let response = try? await session.translate(line)
                    results.append(response?.targetText)
                }
                FileHandle.standardOutput.write(try JSONEncoder().encode(results))
                return
            }
            let result = try await session.translate(input)
            print(result.targetText)
        } catch { exit(12) }
    }
}
