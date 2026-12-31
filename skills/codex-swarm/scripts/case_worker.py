"""Evaluate a data-only subset of Python inside the OS-confined worker.

The reviewer supplies syntax, never a Python code object. Only trusted snapshot
modules and selected standard library functions execute as Python. There is no
eval/exec of the case, import hook, live module dictionary or frame API in its
language. The worker reports events, never an authoritative receipt.
"""
import ast
import builtins
from collections import ChainMap, Counter, defaultdict, deque
from copy import copy, deepcopy
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from enum import Enum
from fractions import Fraction
import inspect
import re
import types
from urllib import parse as urlparse
import functools
import hashlib
import importlib
from inspect import CO_OPTIMIZED
import json
import operator
import os
import sys
from types import FunctionType, MethodType, ModuleType

CALL_BYTES = 240 * 1024
FIXTURES = (ValueError, KeyError, IndexError, TypeError, NameError)
ERRORS = (*FIXTURES, AssertionError, RuntimeError, ZeroDivisionError, ArithmeticError,
          LookupError, OverflowError, AttributeError, Exception)
DATA = (list, dict, set, tuple, str, bytes, frozenset, int, float)
BUILTINS = {name: getattr(builtins, name) for name in (
    'abs all any bin bool bytes callable chr dict divmod enumerate filter float frozenset '
    'hex int len list map max min oct ord pow print range repr reversed round set slice '
    'sorted str sum tuple zip').split()}
BUILTINS.update({exc.__name__: exc for exc in ERRORS})
LIBRARY = {
    'json': 'dumps loads',
    'hashlib': 'sha224 sha256 sha384 sha512 sha3_256 sha3_512 blake2b blake2s',
    'urllib.parse': 'quote unquote quote_plus unquote_plus urlencode parse_qs parse_qsl urlparse urlsplit urljoin urlunparse urlunsplit',
    'dataclasses': 'asdict',
    'sqlite3': 'sqlite_version sqlite_version_info',
    'ssl': 'OPENSSL_VERSION OPENSSL_VERSION_INFO OPENSSL_VERSION_NUMBER HAS_TLSv1_3',
    'math': '*', 'cmath': '*',
    'statistics': 'mean median mode fmean multimode stdev variance quantiles',
    'itertools': 'accumulate chain combinations permutations product repeat islice pairwise',
    'collections': 'Counter defaultdict deque',
    'decimal': 'Decimal', 'fractions': 'Fraction',
    'datetime': 'date datetime time timedelta timezone',
    're': 'match fullmatch search findall split sub escape compile IGNORECASE MULTILINE',
    'string': 'ascii_letters ascii_lowercase ascii_uppercase digits punctuation whitespace',
    'functools': 'reduce', 'operator': 'add sub mul truediv itemgetter',
}
# Only the named APIs of these exact value types are exposed. Class-level
# factories are deliberately separate from instance methods.
DATE_API = 'year month day isoformat weekday isoweekday isocalendar replace strftime toordinal'
CLOCK_API = 'hour minute second microsecond fold tzname utcoffset dst isoformat replace strftime'
DICT_API = 'get items keys values copy setdefault update pop popitem clear'
VALUE_API = {
    complex: 'real imag conjugate',
    date: DATE_API, datetime: DATE_API + ' ' + CLOCK_API + ' date time timetz',
    time: CLOCK_API, timedelta: 'days seconds microseconds total_seconds',
    timezone: 'tzname utcoffset dst',
    re.Match: 'group groups groupdict start end span lastindex lastgroup string',
    re.Pattern: 'match fullmatch search findall finditer split sub subn pattern flags groups groupindex',
    Counter: DICT_API + ' most_common elements subtract total', defaultdict: DICT_API,
    deque: 'append appendleft clear copy count extend extendleft index insert maxlen pop popleft remove reverse rotate',
    Decimal: 'quantize normalize as_tuple is_finite is_nan is_zero sqrt to_integral_value adjusted',
    Fraction: 'numerator denominator limit_denominator as_integer_ratio',
    urlparse.ParseResult: 'scheme netloc path params query fragment username password hostname port geturl',
    urlparse.SplitResult: 'scheme netloc path query fragment username password hostname port geturl',
}
for constructor in (hashlib.sha256, hashlib.sha3_256, hashlib.blake2b, hashlib.blake2s):
    VALUE_API[type(constructor())] = 'update digest hexdigest copy name digest_size block_size'
CLASS_API = {date: 'fromisoformat fromordinal', datetime: 'fromisoformat combine',
             time: 'fromisoformat', timezone: 'utc', Fraction: 'from_decimal from_float'}
UNSAFE_VALUES = (types.FrameType, types.TracebackType, types.CodeType, ModuleType,
                 types.CoroutineType, types.AsyncGeneratorType)
CACHE_WRAPPER = type(functools.lru_cache()(lambda: None))
HIDDEN = {'frame', 'traceback', 'code', 'globals', 'mro', 'format', 'format_map',
          'tb_frame', 'tb_next', 'gi_frame', 'gi_code', 'gi_yieldfrom', 'cr_frame',
          'cr_code', 'ag_frame', 'ag_code', 'f_back', 'f_locals', 'f_globals', 'f_code', 'f_builtins'}


def data_only(value, seen=None):
    if type(value) in (str, bytes, int, float, bool, type(None)):
        return True
    if type(value) not in (list, tuple, dict, set, frozenset):
        return False
    if seen is None:
        seen = set()
    if id(value) in seen:
        return True
    seen.add(id(value))
    return (all(data_only(v, seen) for v in value) and
            (type(value) is not dict or all(data_only(v, seen) for v in value.values())))


class LoopBreak(BaseException):
    pass


class LoopContinue(BaseException):
    pass


BINARY = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
          ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod,
          ast.Pow: operator.pow, ast.BitAnd: operator.and_, ast.BitOr: operator.or_,
          ast.BitXor: operator.xor, ast.LShift: operator.lshift, ast.RShift: operator.rshift}
INPLACE = {ast.Add: operator.iadd, ast.Sub: operator.isub, ast.Mult: operator.imul,
           ast.BitAnd: operator.iand, ast.BitOr: operator.ior, ast.BitXor: operator.ixor}
UNARY = {ast.Not: operator.not_, ast.USub: operator.neg, ast.UAdd: operator.pos, ast.Invert: operator.invert}
COMPARE = {ast.Eq: operator.eq, ast.NotEq: operator.ne, ast.Lt: operator.lt,
           ast.LtE: operator.le, ast.Gt: operator.gt, ast.GtE: operator.ge,
           ast.Is: operator.is_, ast.IsNot: operator.is_not,
           ast.In: lambda a, b: a in b, ast.NotIn: lambda a, b: a not in b}


class Refused(BaseException):
    """Policy failures are never catchable by the case or eligible as fixtures."""


class Exports:
    def __init__(self, values):
        self.values = values


class SnapshotReader(Exports):
    def __iter__(self):
        # Use the same cursor as read/readline, never return the native stream.
        while line := self.values['readline']():
            yield line


def public(name):
    if type(name) is not str or not name.isidentifier() or name.startswith('_'):
        raise Refused('反例只允许访问公开的数据和函数')
    return name


def member(name):
    if public(name) in HIDDEN:
        raise Refused('反例不允许反射或格式化通道')
    return name


def variable(name):
    return name if name == '_' else public(name)


def library(name, project_prefix):
    module = importlib.import_module(name)
    if (getattr(module, '__file__', None) or '').startswith(project_prefix):
        raise Refused('快照模块与标准库重名，无法确认导出来源')
    names = LIBRARY[name]
    keys = vars(module) if names == '*' else names.split()
    return Exports({k: getattr(module, k) for k in keys if not k.startswith('_') and hasattr(module, k)})


class Case:
    def __init__(self, root):
        self.root = root
        self.prefix = str(root) + os.sep
        self.line = 0
        self.scope = dict(BUILTINS, getattr=self.attribute, vars=self.exports, open=self.read_file)
        self.permitted = {id(fn): fn for fn in self.scope.values()}
        self.modules = {}

    def read_file(self, file, mode='r', *, encoding=None):
        # Do not expose a file object, file descriptor, opener or codec lookup.
        if (type(file) is not str or not file or '\x00' in file or ':' in file
                or mode not in ('r', 'rt', 'rb') or encoding not in (None, 'utf-8', 'utf8', 'ascii')
                or 'b' in mode and encoding is not None):
            raise PermissionError('反例只能按相对路径只读打开快照文件')
        path = self.root / file
        if (os.path.isabs(file) or '..' in path.parts or not path.is_relative_to(self.root)
                or any(part.casefold()=='.git' for part in path.relative_to(self.root).parts)
                or path.resolve() != path or not path.is_file()):
            raise PermissionError('反例不能读取快照外的文件、Git 元数据或特殊文件')
        stream = path.open(mode, encoding=None if 'b' in mode else encoding or 'utf-8')
        methods = {k: getattr(stream, k) for k in ('read', 'readline', 'readlines', 'close')}
        self.permitted.update((id(fn), fn) for fn in methods.values())
        return SnapshotReader(methods)

    def itemgetter(self, *keys):
        get = operator.itemgetter(*keys)

        def select(obj, /):
            # Also check each selected item when called indirectly by sorted/map.
            result = get(obj)
            if len(keys) == 1:
                return self.exposed(result)
            return tuple(self.exposed(item) for item in result)

        self.permitted[id(select)] = select
        return select

    def project_function(self, fn):
        if isinstance(fn, MethodType):
            fn = fn.__func__
        if type(fn) is CACHE_WRAPPER:
            fn = fn.__wrapped__
        return (type(fn) is FunctionType and fn.__code__.co_filename.startswith(self.prefix)
                and fn.__globals__.get('__file__') == fn.__code__.co_filename)

    def project_class(self, cls):
        # Re-exports use the class's defining module, not the import alias.
        if not isinstance(cls, type):
            return False
        origin = sys.modules.get(cls.__module__)
        file = getattr(origin, '__file__', None)
        return (isinstance(file, str) and file.startswith(self.prefix)
                and file.endswith('.py') and vars(origin).get(cls.__name__) is cls)

    def project(self, name):
        if name not in self.modules:
            self.modules[name] = self.load(name)
        return self.modules[name]

    def load(self, name):
        for part in name.split('.'):
            public(part)
        if name == 'urllib':
            return Exports({'parse': self.project('urllib.parse')})
        if name in LIBRARY:
            api = library(name, self.prefix)
            if name == 'operator':
                api.values['itemgetter'] = self.itemgetter
            self.permitted.update((id(fn), fn) for fn in api.values.values() if callable(fn))
            return api
        if name.split('.')[0] in sys.stdlib_module_names:
            raise PermissionError('反例不支持此系统模块，请使用公开项目函数和受支持的标准库')
        path = self.root.joinpath(*name.split('.'))
        if not any(p.is_file() and p.resolve() == p for p in (path.with_suffix('.py'), path/'__init__.py')):
            raise Refused('反例只能导入已核实的快照模块')
        module = importlib.import_module(name)
        if not isinstance(module, ModuleType) or getattr(module, '__file__', None) not in (
                str(path.with_suffix('.py')), str(path/'__init__.py')):
            raise Refused('反例模块来源不符')
        # A fresh export table. Never expose the module, imports or its globals.
        values = {}
        for key, value in vars(module).items():
            if key.startswith('_') or key in HIDDEN:
                continue
            if self.project_function(value) or self.project_class(value):
                values[key] = value
                self.permitted[id(value)] = value
            elif (data_only(value)
                  or (type(value) is types.SimpleNamespace and data_only(vars(value)))
                  or (isinstance(value, tuple) and hasattr(type(value), '_fields') and data_only(tuple(value)))):
                # Local edits to a case's copy must never change module globals.
                values[key] = deepcopy(value)
        return Exports(values)

    @staticmethod
    def exports(obj=None):
        if not isinstance(obj, Exports):
            raise Refused('反例只能枚举公开的模块导出')
        return obj.values.copy()

    def exposed(self, value):
        if isinstance(value, UNSAFE_VALUES) or (callable(value) and id(value) not in self.permitted
                and not self.project_function(value) and not self.project_class(value)):
            raise Refused('反例不能取得系统对象或未授权的可调用对象')
        return value

    def attribute(self, obj, name):
        member(name)
        if isinstance(obj, Exports):
            if name not in obj.values:
                raise Refused('反例不能访问未核实的模块属性')
            return obj.values[name]
        cls = obj if isinstance(obj, type) else type(obj)
        if isinstance(obj, type):
            names = CLASS_API.get(cls, '')
        else:
            names = VALUE_API.get(cls, '')
        if (not isinstance(obj, type) and cls in DATA) or name in names.split():
            value = getattr(obj, name)
            if callable(value):
                self.permitted[id(value)] = value
            return value
        if isinstance(obj, types.SimpleNamespace):
            if name in vars(obj):
                return self.exposed(vars(obj)[name])
        if isinstance(obj, tuple) and name in getattr(cls, '_fields', ()):
            return self.exposed(getattr(obj, name))
        if self.project_class(cls):
            if issubclass(cls, Enum):
                if obj is cls and name in cls.__members__:
                    return cls.__members__[name]
                if obj is not cls and name in ('name', 'value'):
                    return self.exposed(getattr(obj, name))
            # Resolve the actual descriptor before binding it. Do not fall
            # through to arbitrary __getattr__, including metaclass methods.
            raw = inspect.getattr_static(obj, name, None)
            if isinstance(raw, (staticmethod, classmethod)):
                raw = raw.__func__
            if isinstance(raw, property) and obj is not cls and self.project_function(raw.fget):
                return self.exposed(raw.__get__(obj, cls))
            if self.project_function(raw):
                return self.exposed(getattr(obj, name))
            if obj is not cls and isinstance(raw, types.MemberDescriptorType):
                return self.exposed(raw.__get__(obj, cls))
            if obj is not cls and name in getattr(obj, '__dict__', {}):
                return self.exposed(raw)
            if data_only(raw):
                owner = next((base for base in cls.__mro__ if name in vars(base)), None)
                if owner is not None and self.project_class(owner) and vars(owner)[name] is raw:
                    return self.exposed(deepcopy(raw))
            if isinstance(obj, dict) and name in DICT_API.split() and raw is vars(dict).get(name):
                value = getattr(obj, name)
                self.permitted[id(value)] = value
                return value
        raise Refused('反例不支持此对象属性或反射操作')

    def boundary(self, fn, /, *args, **kwargs):
        if id(fn) not in self.permitted and not self.project_function(fn):
            raise Refused('反例调用目标必须是已核实的公开函数')
        return self.exposed(fn(*args, **kwargs))

    def bind(self, node, value):
        if isinstance(node, ast.Name):
            self.scope[variable(node.id)] = value
        elif isinstance(node, ast.Subscript):
            target = self.expr(node.value)
            if type(target) not in (dict, list, Counter, defaultdict, deque):
                raise Refused('只能给普通数据容器的元素赋值')
            target[self.expr(node.slice)] = value
        elif isinstance(node, (ast.Tuple, ast.List)):
            values = list(value)
            if len(values) != len(node.elts):
                raise ValueError('unpack')
            for child, item in zip(node.elts, values):
                self.bind(child, item)
        else:
            raise Refused('反例只能为局部变量赋值')

    def statements(self, items):
        for node in items:
            self.line = node.lineno
            if isinstance(node, ast.Import):
                for item in node.names:
                    if item.name == 'urllib.parse' and not item.asname:
                        self.scope['urllib'] = self.project('urllib')
                        continue
                    if '.' in item.name and not item.asname:
                        raise Refused('请用 from 导入子模块的公开函数')
                    self.scope[public(item.asname or item.name)] = self.project(item.name)
            elif isinstance(node, ast.ImportFrom) and not node.level:
                module = self.project(node.module)
                for item in node.names:
                    self.scope[public(item.asname or item.name)] = self.attribute(module, item.name)
            elif isinstance(node, ast.Assign):
                value = self.expr(node.value)
                for target in node.targets:
                    self.bind(target, value)
            elif isinstance(node, ast.AugAssign) and isinstance(node.target, ast.Name) and type(node.op) in BINARY:
                left = self.expr(node.target)
                op = type(node.op)
                # Mutable containers keep their identity for other references.
                fn = BINARY[op]
                if type(left) in (list, dict, set, Counter, defaultdict, deque):
                    fn = INPLACE.get(op, fn)
                self.bind(node.target, fn(left, self.expr(node.value)))
            elif isinstance(node, ast.Expr):
                self.expr(node.value)
            elif isinstance(node, ast.Assert):
                if not self.expr(node.test):
                    if node.msg is not None:
                        raise AssertionError(self.expr(node.msg))
                    raise AssertionError()
            elif isinstance(node, ast.Raise) and node.exc and not node.cause:
                raise self.expr(node.exc)
            elif isinstance(node, ast.If):
                self.statements(node.body if self.expr(node.test) else node.orelse)
            elif isinstance(node, ast.For):
                for item in self.expr(node.iter):
                    self.bind(node.target, item)
                    try:
                        self.statements(node.body)
                    except LoopContinue:
                        continue
                    except LoopBreak:
                        break
                else:
                    self.statements(node.orelse)
            elif isinstance(node, ast.Break):
                raise LoopBreak()
            elif isinstance(node, ast.Continue):
                raise LoopContinue()
            elif isinstance(node, ast.Try):
                try:
                    self.statements(node.body)
                except PermissionError:
                    raise
                except Exception as error:
                    for handler in node.handlers:
                        kinds = handler.type.elts if isinstance(handler.type, ast.Tuple) else [handler.type]
                        if not all(isinstance(k, ast.Name) and BUILTINS.get(k.id) in ERRORS for k in kinds):
                            raise Refused('反例只可按异常类型捕获，不可绑定栈帧')
                        if isinstance(error, tuple(BUILTINS[k.id] for k in kinds)):
                            self.statements(handler.body)
                            break
                    else:
                        raise
                else:
                    self.statements(node.orelse)
            elif not isinstance(node, ast.Pass):
                raise Refused('不支持的反例语句：'+type(node).__name__)

    def expr(self, n):
        visit = self.expr
        self.line = n.lineno
        if isinstance(n, ast.Constant):
            return n.value
        if isinstance(n, ast.Name):
            if variable(n.id) not in self.scope:
                raise NameError(n.id)
            return self.scope[n.id]
        if isinstance(n, ast.Attribute):
            return self.attribute(visit(n.value), n.attr)
        if isinstance(n, ast.Subscript):
            return self.exposed(visit(n.value)[visit(n.slice)])
        if isinstance(n, ast.Slice):
            return slice(*(visit(v) if v else None for v in (n.lower, n.upper, n.step)))
        if isinstance(n, (ast.Tuple, ast.List, ast.Set)):
            return {ast.Tuple: tuple, ast.List: list, ast.Set: set}[type(n)](map(visit, n.elts))
        if isinstance(n, ast.Dict) and all(n.keys):
            return {visit(k): visit(v) for k, v in zip(n.keys, n.values)}
        if isinstance(n, ast.Call) and all(k.arg for k in n.keywords):
            if len({k.arg for k in n.keywords}) != len(n.keywords):
                raise Refused('反例包含重复的关键字参数')
            fn = visit(n.func)
            args = []
            for arg in n.args:
                if isinstance(arg, ast.Starred):
                    args.extend(visit(arg.value))
                else:
                    args.append(visit(arg))
            kwargs = {public(k.arg): visit(k.value) for k in n.keywords}
            self.line = n.lineno
            return self.boundary(fn, *args, **kwargs)
        if isinstance(n, ast.UnaryOp) and type(n.op) in UNARY:
            return UNARY[type(n.op)](visit(n.operand))
        if isinstance(n, ast.BinOp) and type(n.op) in BINARY:
            return BINARY[type(n.op)](visit(n.left), visit(n.right))
        if isinstance(n, ast.IfExp):
            return visit(n.body if visit(n.test) else n.orelse)
        if isinstance(n, ast.BoolOp):
            for operand in n.values:
                value = visit(operand)
                if bool(value) == isinstance(n.op, ast.Or):
                    break
            return value
        if isinstance(n, ast.Compare):
            left = visit(n.left)
            for op, right in zip(n.ops, n.comparators):
                value = visit(right)
                if not COMPARE[type(op)](left, value):
                    return False
                left = value
            return True
        if isinstance(n, ast.JoinedStr):
            return ''.join(visit(part) for part in n.values)
        if isinstance(n, ast.FormattedValue) and n.conversion == -1 and not n.format_spec:
            value = visit(n.value)
            if type(value) not in (str, int, float, bool, type(None)):
                raise Refused('反例插值仅支持普通标量')
            return str(value)
        if isinstance(n, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            # Python creates the outer iterator immediately. Loop targets are
            # local, but deferred expressions read the enclosing names live.
            first = iter(visit(n.generators[0].iter))
            child = copy(self)
            child.scope = ChainMap({}, self.scope)
            def walk(i):
                if i == len(n.generators):
                    yield (child.expr(n.key), child.expr(n.value)) if isinstance(n, ast.DictComp) else child.expr(n.elt)
                    return
                gen = n.generators[i]
                source = first if i == 0 else child.expr(gen.iter)
                for item in source:
                    child.bind(gen.target, item)
                    if all(child.expr(x) for x in gen.ifs):
                        yield from walk(i+1)
            if isinstance(n, ast.GeneratorExp):
                return walk(0)
            return {ast.ListComp: list, ast.DictComp: dict, ast.SetComp: set}[type(n)](walk(0))
        raise Refused('不支持的反例表达式：'+type(n).__name__)


def observe(source, root, write):
    def send(data):
        while data:
            n = write(data)
            if not n:
                raise OSError('incomplete diagnostic')
            data = data[n:]

    encode = json.JSONEncoder(ensure_ascii=True, separators=(',', ':')).encode
    # Detect spliced/partial records even if a project library accidentally
    # writes a syntactically valid line to the pipe. The language's capability
    # checks, not this unkeyed transport checksum, control access to the pipe.
    transcript = hashlib.sha256()
    def emit(item):
        line = encode(item).encode('ascii') + b'\n'
        transcript.update(line)
        send(line)

    send(b'swarm-case-v2\n')
    case = Case(root)
    total = 0
    rejected = None

    @functools.cache
    def report(name):
        nonlocal total, rejected
        total += len(encode(name)) + 1
        if total > CALL_BYTES:
            rejected = 'case diagnostic limit exceeded'
            return
        emit(name)

    @functools.cache
    def taint():
        emit(None)

    def trace(frame, event, arg):
        code = frame.f_code
        # Observe exceptions crossing into the evaluator, including implicit
        # calls such as operators or iteration. Internal handled errors stay internal.
        if code.co_filename == __file__:
            if event == 'exception':
                tb = arg[2]
                while tb:
                    if tb.tb_frame.f_code.co_filename.startswith(case.prefix):
                        taint()
                        break
                    tb = tb.tb_next
            frame.f_trace_lines = False
            return trace
        # Importing a module or class body alone is not a project call.
        if (not rejected and event == 'call' and code.co_filename.startswith(case.prefix)
                and code.co_flags & CO_OPTIMIZED and code.co_name != '__annotate__' and not code.co_name.startswith('<')):
            if frame.f_globals.get('__file__') != code.co_filename:
                raise Refused('反例项目调用位置不可核实')
            report(code.co_filename[len(case.prefix):].replace(os.sep, '/') + ':' + code.co_qualname)
        return None

    # Defense in depth for project callbacks. The language boundary does not
    # depend on CPython emitting an audit event for frame reads.
    active = False
    def audit(event, args):
        nonlocal rejected
        if active and event in ('sys.settrace', 'sys.setprofile', 'sys._current_frames',
                                'gc.get_objects', 'gc.get_referrers', 'gc.get_referents'):
            rejected = rejected or 'case monitoring changed'
            raise Refused(rejected)

    sys.addaudithook(audit)
    gettrace, settrace = sys.gettrace, sys.settrace
    ok = False
    failure = []
    try:
        tree = ast.parse(source, '<case>')
        for node in ast.walk(tree):
            if isinstance(node, ast.ExceptHandler) and node.type is None:
                raise Refused('反例不支持裸 except，请指定异常类型')
            if isinstance(node, ast.Starred) and isinstance(node.ctx, ast.Store):
                raise Refused('反例不支持赋值目标中的星号解包')
            if isinstance(node, ast.Raise) and node.exc is None:
                raise Refused('反例不支持无参数 raise，请显式指定异常')
            if (isinstance(node, ast.Try) and node.finalbody) or (isinstance(node, ast.ExceptHandler) and node.name):
                raise Refused('反例只可按异常类型捕获，不可绑定异常对象或使用 finally')
            if isinstance(node, ast.comprehension) and node.is_async:
                raise Refused('反例不支持异步迭代')
            if isinstance(node, ast.Attribute):
                member(node.attr)
            if isinstance(node, ast.Name) and node.id in ('eval','exec','compile','globals','locals','breakpoint'):
                raise Refused('反例不允许动态执行、读写通道或检查解释器')
        settrace(trace)
        active = True
        case.statements(tree.body)
        ok = True
    except PermissionError as exc:
        rejected = 'PermissionError · ' + (exc.strerror or str(exc))
        raise
    except Refused as exc:
        rejected = str(exc)
        raise
    except FIXTURES as exc:
        if type(exc) in FIXTURES and exc.__context__ is None and exc.__cause__ is None and case.line:
            failure = [type(exc).__name__, case.line]
        raise
    finally:
        active = False
        if not rejected and gettrace() is not trace:
            rejected = 'case trace incomplete'
        settrace(None)
        emit([False, rejected] if rejected else [ok, *failure])
        send(transcript.hexdigest().encode('ascii') + b'\n')
