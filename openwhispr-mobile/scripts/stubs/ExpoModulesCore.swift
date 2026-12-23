// Stand-in for the slice of ExpoModulesCore that AppleLLMModule uses, so CI can
// typecheck that file without installing Pods. It pins the call shapes the module
// relies on; it cannot detect drift in the real framework.
import Foundation

public protocol AnyDefinition {}

@resultBuilder
public struct ModuleDefinitionBuilder {
  public static func buildBlock(_ components: AnyDefinition...) -> ModuleDefinition { ModuleDefinition(components) }
}

public struct ModuleDefinition: AnyDefinition {
  public init(_ definitions: [AnyDefinition]) {}
}

public protocol AnyModule: AnyObject {
  @ModuleDefinitionBuilder
  func definition() -> ModuleDefinition
}

extension AnyModule {
  public func definition() -> ModuleDefinition { ModuleDefinition([AnyDefinition]()) }
}

open class Module: AnyModule {
  public init() {}
}

public protocol Record { init() }

@propertyWrapper
public struct Field<Value> {
  public var wrappedValue: Value
  public init(wrappedValue: Value) { self.wrappedValue = wrappedValue }
}
extension Field where Value: ExpressibleByNilLiteral {
  public init() { self.wrappedValue = nil }
}

public struct Promise {
  public func resolve(_ value: Any? = nil) {}
  public func reject(_ code: String, _ description: String) {}
  public func reject(_ error: Error) {}
}

public struct Name: AnyDefinition { public init(_ name: String) {} }
public struct AsyncFunction: AnyDefinition {
  public init<A>(_ name: String, _ body: @escaping (A) -> Void) {}
  public init<A, B>(_ name: String, _ body: @escaping (A, B) -> Void) {}
}
public struct Function: AnyDefinition {
  public init<A>(_ name: String, _ body: @escaping (A) -> Void) {}
}
