namespace CleanArchitecture.Application.Common.Interfaces;

public interface IInvalidatesCache
{
    string[] InvalidatedCacheKeys { get; }
}
